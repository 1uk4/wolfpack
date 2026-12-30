import type { ApprovalPort } from "../approval.js";
import type { ServiceConnection } from "../client.js";
import { GatewayError } from "../errors.js";
import { cap } from "../result.js";
import { decide, type Refusal } from "../rules.js";
import { GoogleStatus, session, type Session } from "./api.js";
import { calendarTools } from "./calendar.js";
import { gmailTools, LOCKED_TOOLS } from "./gmail.js";
import type { GoogleHttp } from "./http.js";
import type { Ask, Tool } from "./tool.js";
import { oneLine } from "./untrusted.js";

export interface GoogleBackendOptions {
  connectionId: string;
  approvals?: ApprovalPort | undefined;
  http: GoogleHttp;
  accessToken: () => Promise<string>;
  maxResultChars?: number;
  maxResponseBytes?: number;
  timeoutMs?: number;
}

export type GoogleBackend = Pick<ServiceConnection, "listTools" | "callTool">;

type Outcome = Awaited<ReturnType<GoogleBackend["callTool"]>>;

const tools = [...gmailTools, ...calendarTools];

export function createGoogleBackend(options: GoogleBackendOptions): GoogleBackend {
  const { connectionId, approvals, http, accessToken, maxResultChars = 50_000, maxResponseBytes = 4 * 1024 * 1024, timeoutMs = 30_000 } = options;
  const refused = (message: string, refusal?: Refusal): Outcome => ({
    status: "not_sent",
    error: new GatewayError("refused", message),
    ...(refusal && { refusal }),
  });

  async function file(tool: Tool, args: unknown, asked: Ask): Promise<Outcome> {
    if (!approvals) return refused("This needs your OK, and asking is not built yet.");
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
      if (error instanceof GoogleStatus && error.status >= 400 && error.status < 500 && error.status !== 408) return done(error.message, true);
      if (error instanceof GatewayError) return { status: error.sent ? "unknown" : "not_sent", error };
      return { status: "unknown", error: new GatewayError("server_error", "Google's answer could not be used", true) };
    }
  }

  return {
    listTools: () => Promise.resolve({ tools: tools.map((t) => structuredClone(t.listed)), dropped: [] }),

    async callTool(name, args, check, { signal } = {}) {
      if (LOCKED_TOOLS.some((locked) => locked.name === name)) return refused("sending mail is locked for this connection", "blocked");
      const decision = decide({ ...check, tool: name });
      if (!decision.allowed) return refused("the rules do not allow this call", decision.reason);
      const found = tools.find((t) => t.listed.name === name);
      if (!found) return refused("there is no such tool", "missing");
      const parsed = found.schema.safeParse(args);
      if (!parsed.success) {
        const why = parsed.error.issues.map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`).join("; ");
        return refused(`these arguments are not accepted. ${cap(oneLine(why), 500).text}`);
      }
      const google = session(http, accessToken, { maxResponseBytes, timeoutMs }, signal);
      return outcome(google, async () => {
        const result = await found.run(parsed.data, google);
        if (typeof result === "string") return result;
        return file(found, parsed.data, { ...result, summary: google.redact(result.summary) });
      });
    },
  };
}
