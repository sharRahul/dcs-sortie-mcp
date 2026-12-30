/** Scanning known ground in the running game, and what is made of it with DCS closed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { readMizArchive } from "../src/miz/archive.js";
import { newSession, saveSessionAs } from "../src/miz/sessions.js";
import { steepestFor } from "../src/miz/templates.js";
import { openGround, scanGround, scannedGround } from "../src/dcs/ground-scan.js";

/** A stand-in for DCS: flat land north of x = 0, a town around `town`, a bank 2 m high at y = 100. */
async function game(town: { x: number; y: number }) {
  const state = { asked: 0, broken: false };
  const answer = ({ cmd, args }: any) => {
    if (cmd === "mission") return { theatre: "Caucasus" };
    if (cmd === "land") return { points: args.points.map((p: any) => ({ ...p, height: p.y > 80 && p.y < 120 ? 2 : p.y < -4000 ? p.x * 0.045 : 0, surface: 1 })) };
    state.asked++;
    const { centre, radius, spacing } = args, spots: object[] = [];
    for (let x = centre.x - radius; x <= centre.x + radius; x += spacing) for (let y = centre.y - radius; y <= centre.y + radius; y += spacing)
      if (x >= 0 && Math.hypot(x - centre.x, y - centre.y) <= radius) spots.push({ x, y });
    return { searched: !state.broken, sceneryObjects: Math.hypot(centre.x - town.x, centre.y - town.y) < 500 ? 40 : 2, spots: spots.length ? spots : {} };
  };
  const server = net.createServer((socket) => {
    let text = "";
    socket.on("data", (chunk) => { text += chunk; if (text.includes("\n")) socket.end(JSON.stringify({ ok: true, data: answer(JSON.parse(text)) }) + "\n"); });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { state, options: { host: "127.0.0.1", port: (server.address() as net.AddressInfo).port }, close: () => server.close() };
}

test("a scan in the game says with DCS closed where the ground is open, flat and dry", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "dcs-scan-")), dcs = await game({ x: 5000, y: 5000 });
  t.after(() => { dcs.close(); rmSync(dir, { recursive: true, force: true }); });
  // Known places: open land, the town, and one 40 m from the sea.
  const spots = [[2000, 0, 1, 1, 0], [5000, 5000, 1, 1, 1], [40, 9000, 1, 1, 0], [3000, -9000, 1, 1, 0]];
  writeFileSync(path.join(dir, "known-ground.json"), JSON.stringify({ format: "dcs-mcp-known-ground/2", files: [], missions: [], theatres: { Caucasus: { spots, roads: [] } }, flights: [], airfields: {} }));

  assert.equal(scannedGround("Caucasus", dir)(2000, 0), undefined);
  assert.deepEqual(await scanGround("Caucasus", -1, false, dir, dcs.options), { scanned: 0, left: 4, total: 4, good: 0 }, "no time left: nothing is lost");
  assert.deepEqual(await scanGround("Caucasus", 10_000, false, dir, dcs.options), { scanned: 4, left: 0, total: 4, good: 3 });

  const at = scannedGround("Caucasus", dir);
  assert.deepEqual([at(2000, 0), at(2140, -140), at(2000, 80), at(5000, 5000), at(60, 9000), at(-60, 9000)], [true, true, false, false, true, false], "land, its edge, the bank, town, shore, sea");
  // An even slope of 2.6 degrees: a Hawk's radar never fires there, an SA-2's does.
  assert.deepEqual(["Hawk tr", "Hawk pcp", "Hawk ln", "SNR_75V", "Patriot str"].map((type) => at(3000, -9000, steepestFor(type))), [false, false, true, true, true]);
  assert.equal(at(2400, 0), undefined, "beyond what was scanned");
  const { open, scanned, poor } = openGround("Caucasus", dir);
  assert.ok(poor(2000, 0) < poor(5000, 5000), "open land before the town");
  assert.deepEqual([open(5000, 5000), scanned(5000, 5000), scanned(2400, 0)], [false, true, false]);

  // Done once: nothing is asked again unless told to, and a failed search is not remembered as open ground.
  assert.deepEqual(await scanGround("Caucasus", 10_000, false, dir, dcs.options), { scanned: 0, left: 0, total: 4, good: 3 });
  assert.equal(dcs.state.asked, 4);
  assert.equal((await scanGround("Caucasus", 10_000, true, dir, dcs.options)).scanned, 4);
  await assert.rejects(scanGround("Syria", 10_000, false, dir, dcs.options), /does not match/);
  dcs.state.broken = true;
  await assert.rejects(scanGround("Caucasus", 10_000, true, dir, dcs.options), /did not search/);
});

test("a new mission carries the map name DCS itself uses", async () => {
  const session = newSession("Sinai", 28800), dir = mkdtempSync(path.join(tmpdir(), "dcs-name-"));
  try {
    const { outPath } = await saveSessionAs(session, path.join(dir, "sinai.miz")), archive = await readMizArchive(outPath);
    assert.equal(archive.entries.get("theatre"), "SinaiMap");
    assert.match(archive.entries.get("mission")!, /\["theatre"\] = "SinaiMap"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
