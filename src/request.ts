/**
 * What a tool call can do while it is still running: report progress, ask the person something,
 * and notice that the client cancelled it. captureCatalogue wraps every handler in runInRequest, so code far below a handler can
 * use these without the request being passed down. Outside a request (tests, command line) and
 * with clients that support neither, both do nothing.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { SdkError, SdkErrorCode, type ServerContext } from "@modelcontextprotocol/server";

const DIALOG_MS = 120_000;
/** The SDK refuses to send a dialog: the client did not say it has them, or its protocol version cannot carry one. */
const NO_DIALOGS = new Set<string>([SdkErrorCode.CapabilityNotSupported, SdkErrorCode.MethodNotSupportedByProtocolVersion]);
const current = new AsyncLocalStorage<ServerContext | undefined>();

export function runInRequest<T>(ctx: unknown, work: () => T): T {
  return current.run((ctx as ServerContext | undefined)?.mcpReq ? (ctx as ServerContext) : undefined, work);
}

/** The signal the client aborts when it cancels this call. */
export function requestSignal(): AbortSignal | undefined {
  return current.getStore()?.mcpReq.signal;
}

/** Stop here if the client cancelled this call. Call it between steps, where stopping leaves nothing half-written. */
export function throwIfCancelled(): void {
  if (requestSignal()?.aborted) throw new Error("Cancelled");
}

/** Tell the client how far a slow call is, and stop if it was cancelled. `progress` must grow within one call. */
export async function reportProgress(progress: number, total: number, message: string): Promise<void> {
  throwIfCancelled();
  const request = current.getStore()?.mcpReq;
  const progressToken = request?._meta?.progressToken;
  if (!request || progressToken === undefined) return;
  try {
    await request.notify({ method: "notifications/progress", params: { progressToken, progress, total, message } });
  } catch {
    /* progress is a courtesy: never fail the work over it */
  }
}

/**
 * Let the person pick one option in the client's own dialog. undefined = no answer (the client has
 * no dialogs, or they closed it), so every caller needs a sensible way to carry on.
 */
export async function askChoice(message: string, title: string, options: string[]): Promise<string | undefined> {
  const request = current.getStore()?.mcpReq;
  if (!request || !options.length) return undefined;
  try {
    const answer = await request.elicitInput(
      { message, requestedSchema: { type: "object", properties: { choice: { type: "string", title, enum: options } }, required: ["choice"] } },
      { timeout: DIALOG_MS },
    );
    const choice = answer.action === "accept" ? answer.content?.choice : undefined;
    return typeof choice === "string" && options.includes(choice) ? choice : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Ask before something that is hard to undo. undefined = go ahead; otherwise the text to answer
 * with. Only for a client without dialogs does the assistant ask in the chat and call again with
 * confirm=true; where the person can be asked directly, a failed or unanswered dialog is a no.
 */
export async function confirmFirst(question: string, confirmed: boolean): Promise<string | undefined> {
  const request = current.getStore()?.mcpReq;
  if (request) {
    try {
      const answer = await request.elicitInput(
        { message: question, requestedSchema: { type: "object", properties: { confirm: { type: "boolean", title: "Yes, go ahead" } }, required: ["confirm"] } },
        { timeout: DIALOG_MS },
      );
      return answer.action === "accept" && answer.content?.confirm === true ? undefined : "The user did not confirm, so nothing was done.";
    } catch (error) {
      throwIfCancelled();
      if (!(error instanceof SdkError && NO_DIALOGS.has(error.code)))
        return "The confirmation was not answered, so nothing was done.";
    }
  }
  return confirmed ? undefined : `Not done yet: the user has to agree first. Ask them: "${question}" If they say yes, call this again with confirm=true.`;
}
