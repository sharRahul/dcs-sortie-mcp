/**
 * Live DCS bridge client.
 *
 * Connects over TCP to the DCS hook server (see runtime/dcs/Hooks/dcs-mcp-hook.lua),
 * sends one JSON request line, and reads one newline-terminated JSON response.
 *
 * Wire protocol (newline-terminated JSON, one round trip per connection):
 *   -> {"cmd":"<name>","args":{...},"env":"mission"|"export"}
 *   <- {"ok":true,"data":<any>} | {"ok":false,"error":"<message>"}
 */
import net from "node:net";
import { BRIDGE_DEFAULT_HOST, BRIDGE_DEFAULT_PORT, BRIDGE_TIMEOUT_MS } from "../constants.js";

/** Host from DCS_BRIDGE_HOST, or the built-in default. */
export const bridgeHost = (): string => process.env.DCS_BRIDGE_HOST?.trim() || BRIDGE_DEFAULT_HOST;

/**
 * Default port from DCS_BRIDGE_PORT, falling back to the built-in default.
 *
 * A malformed env var must not become a NaN default: that would fail schema
 * validation on every bridge call with an error pointing at the caller's
 * arguments rather than at the real cause.
 */
export function bridgePort(): number {
  const raw = process.env.DCS_BRIDGE_PORT;
  if (raw === undefined || raw.trim() === "") return BRIDGE_DEFAULT_PORT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    console.error(
      `dcs-sortie-mcp: ignoring invalid DCS_BRIDGE_PORT='${raw}' (expected 1-65535); ` +
        `using ${BRIDGE_DEFAULT_PORT}`
    );
    return BRIDGE_DEFAULT_PORT;
  }
  return parsed;
}

export interface BridgeOptions {
  host: string;
  port: number;
  timeoutMs?: number;
}

export interface BridgeRequest {
  cmd: string;
  args?: Record<string, unknown>;
  env?: "mission" | "export" | "server";
}

export class BridgeError extends Error {
  constructor(message: string, public readonly code = "BRIDGE_ERROR", public readonly retryable = false) {
    super(message);
    this.name = "BridgeError";
  }
}

interface BridgeEnvelope {
  ok: boolean;
  data?: unknown;
  error?: string;
}

/** Send one request to the DCS hook server and return its `data` payload. */
export function bridgeRequest(request: BridgeRequest, opts: BridgeOptions): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? BRIDGE_TIMEOUT_MS;
  if (!opts.host || !Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535 || !Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
    return Promise.reject(new BridgeError('Invalid bridge host/port/timeout (timeout must be 1..120000ms)', 'INVALID_OPTIONS'));
  const payload = JSON.stringify(request);

  if (Buffer.byteLength(payload) > 4 * 1024 * 1024) return Promise.reject(new BridgeError('Bridge request exceeds 4 MiB', 'REQUEST_TOO_LARGE'));
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    // Pieces of the reply line, joined and decoded once the newline arrives. Only the new piece is searched:
    // growing one string and rescanning it made a large reply cost quadratic time.
    const pieces: Buffer[] = [];
    let bytes = 0;
    const received = () => Buffer.concat(pieces).toString("utf8");
    let settled = false;

    const timedOut = () =>
      reject(
        new BridgeError(
          `Timed out after ${timeoutMs}ms contacting the DCS hook server at ${opts.host}:${opts.port}. ` +
            `Is DCS running with runtime/dcs/Hooks/dcs-mcp-hook.lua installed and a mission loaded?`, "TIMEOUT", true
        )
      );

    // Hard deadline. `socket.setTimeout` is an *idle* timer that stops firing once
    // the socket closes, so on its own it cannot rescue a connection the hook
    // closed without answering. This timer always fires.
    const deadline = setTimeout(() => finish(timedOut), timeoutMs);
    deadline.unref?.();

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      socket.destroy();
      fn();
    };

    // The peer closing before a full line arrived must reject, not hang forever.
    const onClosed = () =>
      finish(() =>
        reject(
          new BridgeError(
            bytes === 0
              ? `The DCS hook server at ${opts.host}:${opts.port} accepted the connection but closed it ` +
                `without replying. Check that a mission is running and that dcs-mcp-hook.lua loaded ` +
                `(look for "DCS Sortie MCP" lines in Saved Games/DCS/Logs/dcs.log).`
              : `The DCS hook server at ${opts.host}:${opts.port} closed the connection mid-response ` +
                `(incomplete reply: ${JSON.stringify(received().slice(0, 200))}).`
          )
        )
      );
    socket.on("close", onClosed);
    socket.on("end", onClosed);

    socket.setTimeout(timeoutMs);
    socket.on("timeout", () => finish(timedOut));
    socket.on("error", (err) =>
      finish(() =>
        reject(
          new BridgeError(
            `Cannot reach the DCS hook server at ${opts.host}:${opts.port} (${err.message}). ` +
              `Install runtime/dcs/Hooks/dcs-mcp-hook.lua into Saved Games/DCS/Scripts/Hooks and start DCS.`
          )
        )
      )
    );

    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) { finish(() => reject(new BridgeError('Bridge response exceeds 8 MiB', 'RESPONSE_TOO_LARGE'))); return; }
      const newline = chunk.indexOf(0x0a); // never part of a multibyte UTF-8 character
      pieces.push(newline === -1 ? chunk : chunk.subarray(0, newline));
      if (newline === -1) return;
      const line = received().trim();
      finish(() => {
        let env: BridgeEnvelope;
        try {
          env = JSON.parse(line) as BridgeEnvelope;
        } catch {
          reject(new BridgeError(`Bridge returned malformed JSON: ${line.slice(0, 300)}`));
          return;
        }
        if (!env || typeof env !== 'object' || typeof env.ok !== 'boolean') {
          reject(new BridgeError('Bridge response must contain boolean ok', 'MALFORMED_RESPONSE')); return;
        }
        if (!env.ok) {
          reject(new BridgeError(env.error ?? "DCS hook server reported an error"));
          return;
        }
        resolve(env.data);
      });
    });

    socket.connect(opts.port, opts.host, () => {
      socket.write(`${payload}\n`);
    });
  });
}
