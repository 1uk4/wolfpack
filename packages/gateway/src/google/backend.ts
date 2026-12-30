import type { ApprovalPort, ApprovalRequest, RunApproved } from "../approval.js";
import type { ServiceConnection } from "../client.js";
import { GatewayError } from "../errors.js";
import { cap } from "../result.js";
import { decide, type Refusal } from "../rules.js";
import type { RuleStore } from "../stores.js";
import { GoogleStatus, session, type Session } from "./api.js";
import { calendarTools } from "./calendar.js";
import { gmailTools, LOCKED_TOOLS } from "./gmail.js";
import type { Requester } from "../guarded-fetch.js";
import type { Ask, Tool } from "./tool.js";
import { oneLine } from "./untrusted.js";

export interface GoogleBackendOptions {
  connectionId: string;
  approvals?: ApprovalPort | undefined;
  rules: RuleStore;
  http: Requester;
  accessToken: () => Promise<string>;
  maxResultChars?: number;
  maxResponseBytes?: number;
  timeoutMs?: number;
}

export type GoogleBackend = Pick<ServiceConnection, "listTools" | "callTool"> & { runApproved: RunApproved };

type Outcome = Awaited<ReturnType<ServiceConnection["callTool"]>>;

const tools = [...gmailTools, ...calendarTools];

export function createGoogleBackend(options: GoogleBackendOptions): GoogleBackend {
  const { connectionId, approvals, rules, http, accessToken, maxResultChars = 50_000, maxResponseBytes = 4 * 1024 * 1024, timeoutMs = 30_000 } = options;
  const refused = (message: string, refusal?: Refusal): Outcome => ({
    status: "not_sent",
    error: new GatewayError("refused", message),
    ...(refusal && { refusal }),
  });

  async function file(tool: Tool, args: unknown, asked: Ask): Promise<Outcome> {
    if (!approvals) return refused("This needs the owner's OK, and asking first isn't available yet. Nothing was sent.");
    let id;
    try {
      ({ id } = await approvals.file({ connectionId, tool: tool.listed.name, args, ...asked }));
    } catch {
      return refused("this needs the owner's OK, and the request for it could not be filed");
    }
    return refused(`Waiting for the owner's OK (request ${oneLine(id)}). Nothing has been done yet; do not call again.`);
  }

  async function outcome(google: Session, work: () => Promise<string | Outcome>): Promise<Outcome> {
    const done = (text: string, isError: boolean): Outcome => ({ status: "done", isError, ...cap(google.redact(text), maxResultChars) });
    try {
      const result = await work();
      return typeof result === "string" ? done(result, false) : result;
    } catch (error) {
      if (error instanceof GoogleStatus && error.status === 401) {
        return { status: "not_sent", error: new GatewayError("wrong_key", "Google did not accept the sign-in, so this was not done; try again") };
      }
      if (error instanceof GoogleStatus && error.status >= 400 && error.status < 500 && error.status !== 408) return done(error.message, true);
      if (error instanceof GatewayError) {
        const said = cap(google.redact(error.message), maxResultChars).text;
        return { status: error.sent ? "unknown" : "not_sent", error: new GatewayError(error.kind, said, error.sent) };
      }
      return { status: "unknown", error: new GatewayError("server_error", "Google's answer could not be used", true) };
    }
  }

  function prepare(name: string, args: unknown): { tool: Tool; args: unknown } | { refusal: Outcome } {
    const found = tools.find((t) => t.listed.name === name);
    if (!found) return { refusal: refused("there is no such tool", "missing") };
    const parsed = found.schema.safeParse(args);
    if (parsed.success) return { tool: found, args: parsed.data };
    const why = parsed.error.issues.map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join("; ");
    return { refusal: refused(`these arguments are not accepted. ${cap(oneLine(why), 500).text}`) };
  }

  function gate(name: string, check: Parameters<ServiceConnection["callTool"]>[2]): Outcome | undefined {
    if (LOCKED_TOOLS.some((locked) => locked.name === name)) return refused("sending mail is locked for this connection", "blocked");
    const decision = decide({ ...check, tool: name });
    return decision.allowed ? undefined : refused("the rules do not allow this call", decision.reason);
  }

  async function runApproved(request: ApprovalRequest, signal: AbortSignal): Promise<Outcome> {
    if (signal.aborted) return { status: "not_sent", error: new GatewayError("aborted", "the call was stopped") };
    const { tool: name, precondition, emailGuests } = request;
    if (request.connectionId !== connectionId) return refused("the approval is for another connection");
    let current;
    try {
      current = await rules.read(connectionId);
    } catch {
      return refused("the rules could not be read");
    }
    const currentHash = tools.find((t) => t.listed.name === name)?.listed.hash;
    const stopped = gate(name, { rule: current.tools[name], blocked: current.blocked, currentHash });
    if (stopped) return stopped;
    const ready = prepare(name, request.args);
    if ("refusal" in ready) return ready.refusal;
    if (typeof emailGuests !== "boolean" || (emailGuests && !ready.tool.invites)) return refused("the approval does not fit this call");
    const google = session(http, accessToken, { maxResponseBytes, timeoutMs }, signal);
    return outcome(google, () => ready.tool.approved(ready.args, google, { precondition, emailGuests }));
  }

  return {
    runApproved,
    listTools: () => Promise.resolve({ tools: tools.map((t) => structuredClone(t.listed)), dropped: [] }),

    async callTool(name, args, check, { signal } = {}) {
      const stopped = gate(name, check);
      if (stopped) return stopped;
      const ready = prepare(name, args);
      if ("refusal" in ready) return ready.refusal;
      const google = session(http, accessToken, { maxResponseBytes, timeoutMs }, signal);
      return outcome(google, async () => {
        const result = await (check.ask ? ready.tool.hold(ready.args, google) : ready.tool.run(ready.args, google));
        if (typeof result === "string") return result;
        return file(ready.tool, ready.args, { ...result, summary: google.redact(result.summary) });
      });
    },
  };
}
