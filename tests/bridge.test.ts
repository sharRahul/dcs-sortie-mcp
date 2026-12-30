import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { bridgePort, bridgeRequest, BridgeError } from "../src/bridge/client.js";
import { liveUnfit, liveWater } from "../src/terrain/providers.js";
import { registerRuntimeTools } from "../src/tools/runtime.js";
import { registerTerrainTools } from "../src/tools/terrain.js";
import { registerTerrainPlacementTools } from "../src/tools/terrain-placement.js";

/** Start a one-shot fake DCS hook server that returns `respond(request)` as an envelope. */
function fakeHook(respond: (req: any) => object): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl === -1) return;
        const req = JSON.parse(buf.slice(0, nl));
        socket.write(JSON.stringify(respond(req)) + "\n");
        socket.end();
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({ port, close: () => server.close() });
    });
  });
}

test("bridge sends the request and returns data on ok:true", async () => {
  let received: any;
  const hook = await fakeHook((req) => {
    received = req;
    return { ok: true, data: { pong: true, echo: req.cmd } };
  });
  try {
    const data = (await bridgeRequest(
      { cmd: "ping", args: { a: 1 } },
      { host: "127.0.0.1", port: hook.port }
    )) as any;
    assert.equal(received.cmd, "ping");
    assert.deepEqual(received.args, { a: 1 });
    assert.equal(data.pong, true);
    assert.equal(data.echo, "ping");
  } finally {
    hook.close();
  }
});

test("bridge throws BridgeError on ok:false", async () => {
  const hook = await fakeHook(() => ({ ok: false, error: "no mission running" }));
  try {
    await assert.rejects(
      () => bridgeRequest({ cmd: "units" }, { host: "127.0.0.1", port: hook.port }),
      (err: unknown) => err instanceof BridgeError && /no mission running/.test((err as Error).message)
    );
  } finally {
    hook.close();
  }
});

test("bridge errors clearly when nothing is listening", async () => {
  await assert.rejects(
    () => bridgeRequest({ cmd: "ping" }, { host: "127.0.0.1", port: 1, timeoutMs: 500 }),
    (err: unknown) => err instanceof BridgeError
  );
});

/** Server that accepts a connection and then behaves badly. */
function rudeHook(behave: (socket: net.Socket) => void): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = net.createServer(behave);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({ port, close: () => server.close() });
    });
  });
}

test("bridge rejects when the hook closes without replying (never hangs)", async () => {
  const hook = await rudeHook((socket) => socket.end());
  try {
    await assert.rejects(
      () => bridgeRequest({ cmd: "ping" }, { host: "127.0.0.1", port: hook.port, timeoutMs: 10_000 }),
      (err: unknown) => err instanceof BridgeError && /closed it without replying/.test((err as Error).message)
    );
  } finally {
    hook.close();
  }
});

test("bridge rejects on a truncated response instead of waiting for a newline", async () => {
  const hook = await rudeHook((socket) => {
    socket.write('{"ok":true,"da');
    socket.end();
  });
  try {
    await assert.rejects(
      () => bridgeRequest({ cmd: "ping" }, { host: "127.0.0.1", port: hook.port, timeoutMs: 10_000 }),
      (err: unknown) => err instanceof BridgeError && /mid-response/.test((err as Error).message)
    );
  } finally {
    hook.close();
  }
});

test("bridge times out when the hook accepts but never answers or closes", async () => {
  const sockets: net.Socket[] = [];
  const hook = await rudeHook((socket) => sockets.push(socket)); // hold it open, say nothing
  try {
    await assert.rejects(
      () => bridgeRequest({ cmd: "ping" }, { host: "127.0.0.1", port: hook.port, timeoutMs: 300 }),
      (err: unknown) => err instanceof BridgeError && /Timed out after 300ms/.test((err as Error).message)
    );
  } finally {
    for (const s of sockets) s.destroy();
    hook.close();
  }
});

test('bridge rejects malformed success envelopes and invalid options before connecting', async () => {
 const hook = await fakeHook(() => ({ ok: 'yes', data: 'untrusted' }));
 try { await assert.rejects(bridgeRequest({ cmd: 'status' }, { host: '127.0.0.1', port: hook.port }), /envelope|boolean|Malformed/i); }
 finally { hook.close(); }
 await assert.rejects(bridgeRequest({ cmd: 'ping' }, { host: '127.0.0.1', port: 0 }), (e: any) => e.code === 'INVALID_OPTIONS');
 await assert.rejects(bridgeRequest({ cmd: 'ping', args: { text: 'x'.repeat(4 * 1024 * 1024) } }, { host: '127.0.0.1', port: 1 }), (e: any) => e.code === 'REQUEST_TOO_LARGE');
});
test('bridge preserves a multibyte UTF8 sequence split across TCP reads', async () => {
 const server = net.createServer(socket => { socket.once('data', () => { const bytes = Buffer.from(JSON.stringify({ ok: true, data: '航空' }) + '\n'); const split = bytes.indexOf(Buffer.from('航')) + 1; socket.write(bytes.subarray(0, split)); setTimeout(() => socket.end(bytes.subarray(split)), 10); }); });
 await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
 try { assert.equal(await bridgeRequest({ cmd: 'ping' }, { host: '127.0.0.1', port: (server.address() as net.AddressInfo).port }), '航空'); }
 finally { server.close(); }
});
test('bridge reads a large reply that arrives in many small pieces, and ignores anything after the first line', async () => {
 const data = Array.from({ length: 3000 }, (_, i) => `航空 ${i}`);
 const bytes = Buffer.from(JSON.stringify({ ok: true, data }) + '\n{"ok":false,"error":"second line"}\n');
 const hook = await rudeHook(socket => { socket.setNoDelay(true); socket.once('data', async () => {
  for (let i = 0; i < bytes.length; i += 1009) { socket.write(bytes.subarray(i, i + 1009)); await new Promise(r => setImmediate(r)); }
  socket.end();
 }); socket.on('error', () => {}); });
 try { assert.deepEqual(await bridgeRequest({ cmd: 'ping' }, { host: '127.0.0.1', port: hook.port }), data); }
 finally { hook.close(); }
});
test('bridge refuses a reply over 8 MiB', async () => {
 const hook = await rudeHook(socket => { socket.on('error', () => {}); socket.once('data', () => socket.write(Buffer.alloc(8 * 1024 * 1024 + 1, 0x20))); });
 try { await assert.rejects(bridgeRequest({ cmd: 'ping' }, { host: '127.0.0.1', port: hook.port }), (e: any) => e.code === 'RESPONSE_TOO_LARGE'); }
 finally { hook.close(); }
});

test("DCS_BRIDGE_PORT is used by the water check and by every live tool's default", async () => {
  const hook = await fakeHook((req) => ({ ok: true, data: req.cmd === "mission" ? { theatre: "Kola" } : { points: req.args.points.map((p: any) => ({ ...p, height: 0, surface: p.x > 0 ? 3 : 1 })) } }));
  const previous = process.env.DCS_BRIDGE_PORT;
  process.env.DCS_BRIDGE_PORT = String(hook.port);
  try {
    const water = await liveWater("Kola");
    assert.deepEqual(await water!([{ x: 5, y: 0 }, { x: -5, y: 0 }]), [true, false]);
    assert.equal(await liveWater("Syria"), undefined, "another map is running");

    const defaults: Record<string, unknown> = {};
    const server = { registerTool: (name: string, config: any) => { const port = config.inputSchema?.shape?.port; if (port) defaults[name] = port.parse(undefined); } } as never;
    for (const register of [registerRuntimeTools, registerTerrainTools, registerTerrainPlacementTools]) register(server);
    assert.ok(Object.keys(defaults).length > 5);
    for (const [name, port] of Object.entries(defaults)) assert.equal(port, hook.port, name);

    process.env.DCS_BRIDGE_PORT = "none";
    assert.equal(bridgePort(), 8899);
  } finally {
    if (previous === undefined) delete process.env.DCS_BRIDGE_PORT; else process.env.DCS_BRIDGE_PORT = previous;
    hook.close();
  }
});

test("the check for buildings and slope asks DCS around each point and is absent when DCS cannot answer", async () => {
  let searched = true;
  const hook = await fakeHook((req) => ({ ok: true, data: req.cmd === "mission" ? { theatre: "Kola" } : req.cmd === "land" ? { points: req.args.points.map((p: any) => ({ ...p, height: p.y > 100 ? p.y * 0.1 : 0, surface: 1 })) } : { searched, sceneryObjects: Math.abs(req.args.centre.x), found: req.args.centre.x < 0 ? 0 : 1 } }));
  const previous = process.env.DCS_BRIDGE_PORT;
  process.env.DCS_BRIDGE_PORT = String(hook.port);
  try {
    assert.deepEqual(await (await liveUnfit("Kola"))!([{ x: 11, y: 0 }, { x: 10, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 200 }]), [true, false, true, false, true], "many around, a few further off, one close by, none, a slope");
    assert.equal(await liveUnfit("Syria"), undefined, "another map is running");
    searched = false;
    assert.equal(await liveUnfit("Kola"), undefined, "a failed search is not open ground");
  } finally {
    if (previous === undefined) delete process.env.DCS_BRIDGE_PORT; else process.env.DCS_BRIDGE_PORT = previous;
    hook.close();
  }
});
