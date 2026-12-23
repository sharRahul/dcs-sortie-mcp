import { Transform } from "node:stream";
import type { Transport, JSONRPCMessage, RequestId } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { assertInputBudget } from "./input-budget.js";

/**
 * SDK framing bounds bytes; this bounds JSON topology before schema validation, and answers
 * every accepted request before closing. SDK v2 closes as soon as stdin ends, which dropped the
 * reply of any tool still working for a client that sends a batch and then closes its end.
 */
export class GuardedStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  /** Sees every accepted message before the server does. */
  beforeMessage?: (message: JSONRPCMessage) => void;
  private readonly unanswered = new Set<RequestId>();
  private finish?: () => void;
  /** stdin, except that its end is held back until nothing is unanswered. */
  private readonly input = new Transform({
    transform: (chunk, _encoding, done) => done(null, chunk),
    flush: (done) => {
      this.finish = done;
      this.finishWhenIdle();
    },
  });
  private readonly inner = new StdioServerTransport(this.input, process.stdout, { maxBufferSize: 64 * 1024 * 1024 });

  private finishWhenIdle() {
    // Deferred, so the last chunk has been read and an answer being sent has been written.
    setImmediate(() => {
      if (!this.finish || this.unanswered.size) return;
      if (this.input.readableLength) return this.finishWhenIdle();
      const done = this.finish;
      this.finish = undefined;
      done();
    });
  }

  private settled(id: RequestId | undefined) {
    if (id !== undefined && this.unanswered.delete(id)) this.finishWhenIdle();
  }

  async start() {
    this.inner.onclose = () => {
      process.stdin.unpipe(this.input);
      process.stdin.pause();
      this.onclose?.();
    };
    this.inner.onerror = (e) => this.onerror?.(e);
    this.inner.onmessage = (message) => {
      try {
        assertInputBudget(message);
      } catch (e) {
        if ("id" in message)
          void this.inner
            .send({ jsonrpc: "2.0", id: message.id, error: { code: -32602, message: (e as Error).message } })
            .catch((error) => this.onerror?.(error));
        return;
      }
      if ("method" in message) {
        if ("id" in message) this.unanswered.add(message.id);
        // A cancelled request gets no answer.
        else if (message.method === "notifications/cancelled") this.settled(message.params?.requestId as RequestId | undefined);
      }
      this.beforeMessage?.(message);
      this.onmessage?.(message);
    };
    await this.inner.start();
    process.stdin.on("error", (e) => this.onerror?.(e));
    process.stdin.once("close", () => this.input.end());
    process.stdin.pipe(this.input);
  }

  async close() {
    await this.inner.close();
  }

  async send(message: JSONRPCMessage) {
    try {
      await this.inner.send(message);
    } finally {
      if (!("method" in message)) this.settled(message.id);
    }
  }
}
