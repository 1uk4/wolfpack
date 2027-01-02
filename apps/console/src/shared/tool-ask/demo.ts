import type { PendingCard } from "@wolfpack/protocol";
import { DESIGN_CATALOGUE_ENABLED } from "../design/enabled";
import type { ToolAskApi } from "../query/tool-asks-service";
import type { AskAction, ShownAsk } from "./tool-action";

const action = (over: Partial<Extract<AskAction, { argsJson: string }>> = {}): AskAction => ({
  wolf: "demo",
  connectionId: "cn-demo",
  service: "other",
  origin: "https://tools.example.com",
  tool: "send_message",
  definitionHash: "sha256:0000000000000000",
  credentialGeneration: "1",
  argsJson: '{"channel":"general","count":3,"text":"The build is green."}',
  summary: "Send a message to general",
  emailGuests: false,
  ...over,
});

const ask = (name: string, over: Partial<ShownAsk> = {}): ShownAsk => ({
  id: `ask-demo-${name}`,
  action: action(over.helperUser ? { summary: "" } : {}),
  state: "pending",
  filedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 23 * 3_600_000).toISOString(),
  ...over,
});

const hidden = (): AskAction => {
  const { argsJson: _j, summary: _s, ...shown } = action() as Extract<AskAction, { argsJson: string }>;
  return { ...shown, argsHidden: true };
};

const samples = (): ShownAsk[] => [
  ask("short"),
  ask("long", { action: action({ argsJson: JSON.stringify({ text: "A long paragraph to read in full. ".repeat(40) }) }) }),
  ask("unicode", {
    action: action({
      summary: "Send a message to g\u0435neral\u200b",
      argsJson: JSON.stringify({ "chan\u200bnel": "g\u0435neral", text: "invoice\u202Egpj.exe\u00a0done\nsecond line" }),
    }),
  }),
  ask("calendar", {
    action: action({
      origin: "https://calendar.googleapis.com",
      tool: "update_event",
      summary: "Add a guest to Lunch, Friday 12:00",
      argsJson: '{"attendees":["sam@example.com"],"eventId":"evt-1"}',
      precondition: { eventId: "evt-1", etag: '"3000"' },
      emailGuests: true,
    }),
  }),
  ask("hidden", { action: hidden() }),
  ask("approved", { state: "approved" }),
  ask("sending", { state: "sending" }),
  ask("done", { state: "done" }),
  ask("error", { state: "done", serviceError: true }),
  ask("not-sent", { state: "not_sent", reason: "the service is not connected" }),
  ask("unknown", { state: "unknown", reason: "the wolf restarted while sending" }),
  ask("declined", { state: "declined" }),
  ask("expired", { state: "expired" }),
  ask("void", { state: "void", reason: "the tool's definition changed" }),
  ask("fail"),
  ask("helper", { helperUser: "builder" }),
  ask("helper-approved", { helperUser: "builder", state: "approved" }),
  ask("helper-error", { helperUser: "builder", state: "done", serviceError: true }),
  ask("helper-unknown", { helperUser: "builder", state: "unknown" }),
];

export const isDemoAsk = (id: string): boolean => (process.env.NODE_ENV !== "production" || DESIGN_CATALOGUE_ENABLED) && id.startsWith("ask-demo-");
export const demoAskIds = (): string[] => samples().map((a) => a.id);

let store: Map<string, ShownAsk> | undefined;
const asks = () => (store ??= new Map(samples().map((a) => [a.id, a])));
const refuse = (code: string, message: string) => Object.assign(new Error(message), { code });

function decide(id: string, state: "approved" | "declined") {
  const a = asks().get(id)!;
  if (id === "ask-demo-fail") {
    asks().set(id, { ...a, state: "void", reason: "the tool's definition changed" });
    throw refuse("conflict", "This request was cancelled: the tool's definition changed.");
  }
  asks().set(id, { ...a, state });
  return {} as never;
}

export const demoAskApi: ToolAskApi = {
  getRequest: async ({ path }) => {
    const found = asks().get(path.rid);
    if (!found) throw refuse("not_found", "no such request");
    return { request: { kind: "tool_call", ask: found, helperUser: found.helperUser } } as never;
  },
  listRequests: async () => ({ requests: [] }),
  approveRequest: async ({ path }) => decide(path.rid, "approved"),
  rejectRequest: async ({ path }) => decide(path.rid, "declined"),
};

function demoOn(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  try {
    return globalThis.localStorage?.getItem("wolfpack.dev.toolAskDemo") === "1";
  } catch {
    return false;
  }
}

export const demoAskCard = (askId: string): PendingCard =>
  ({ callId: `tool-ask-${askId}`, card: { tool: "service_call", fields: [], meta: { row: "tool-ask", askId } } }) as unknown as PendingCard;
export const surfaceDemoAskIds = (): string[] => (demoOn() ? ["ask-demo-short", "ask-demo-long", "ask-demo-unicode"] : []);
