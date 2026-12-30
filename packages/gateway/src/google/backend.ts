import type { ServiceConnection } from "../client.js";
import { GatewayError } from "../errors.js";
import { cap } from "../result.js";
import { decide, type Refusal } from "../rules.js";
import { GoogleStatus, session, type Session } from "./api.js";
import { gmailTools, LOCKED_TOOLS } from "./gmail.js";
import type { GoogleHttp } from "./http.js";
import { oneLine } from "./untrusted.js";

export interface GoogleBackendOptions {
  http: GoogleHttp;
  accessToken: () => Promise<string>;
  maxResultChars?: number;
  maxResponseBytes?: number;
  timeoutMs?: number;
}

export type GoogleBackend = Pick<ServiceConnection, "listTools" | "callTool">;

type Outcome = Awaited<ReturnType<GoogleBackend["callTool"]>>;

const tools = gmailTools;

export function createGoogleBackend(options: GoogleBackendOptions): GoogleBackend {
  const { http, accessToken, maxResultChars = 50_000, maxResponseBytes = 4 * 1024 * 1024, timeoutMs = 30_000 } = options;
  const refused = (message: string, refusal?: Refusal): Outcome => ({
    status: "not_sent",
    error: new GatewayError("refused", message),
    ...(refusal && { refusal }),
  });

  async function outcome(google: Session, work: () => Promise<string>): Promise<Outcome> {
    const done = (text: string, isError: boolean): Outcome => ({ status: "done", isError, ...cap(google.redact(text), maxResultChars) });
    try {
      return done(await work(), false);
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
      return outcome(google, () => found.run(parsed.data, google));
    },
  };
}
