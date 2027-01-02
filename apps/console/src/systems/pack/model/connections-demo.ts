import {
  googleConnectionUrl,
  SIGN_IN_ANSWER_UNUSABLE,
  SIGN_IN_NOT_OPEN,
  SIGN_IN_NOT_SET_UP,
  SIGN_IN_UNANSWERED,
  type Connection,
  type ConnectionSignIn,
  type ConnectionTool,
} from "@wolfpack/protocol";
import type { ConnectionsApi } from "../../../shared/query/connections-service";
import { helperDemo } from "./helper-demo";
import { POSTHOG_ROWS } from "./posthog-rows";

const AT = "2026-01-01T00:00:00.000Z";
const connection = (id: string, name: string, over: Partial<Connection> = {}): Connection => ({
  id,
  wolf: "demo",
  service: "other",
  name,
  url: `https://${name}/mcp`,
  auth: "key",
  keyHeader: "Authorization",
  state: "connected",
  keyPending: false,
  updatedAt: AT,
  ...over,
});
const failed = (reason: NonNullable<Connection["failure"]>["reason"]) => ({ reason, at: AT });

const tool = (name: string, over: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name,
  description: `Example tool ${name}.`,
  hints: {},
  hash: "sha256:0000000000000000",
  schemaBytes: 100,
  mode: "off",
  status: "off",
  ...over,
});
const allowed = { mode: "allow", status: "allowed" } as const;

function otherTools(): ConnectionTool[] {
  const long = "A very long description from the service. ".repeat(20);
  return [
    tool("read_notes", { hints: { readOnly: true }, ...allowed }),
    tool("search_notes", { hints: { readOnly: true }, mode: "allow", status: "changed" }),
    tool("send_note", { mode: "ask", status: "ask" }),
    tool("delete_everything", { hints: { destructive: true }, status: "blocked" }),
    tool("old_export", { status: "unavailable", mode: "allow", description: undefined, hash: undefined, hints: undefined }),
    tool(`<img src=x onerror=alert(1)>_${"x".repeat(90)}`, { description: `<a href="https://example.com">click</a> \u202e${long}`.slice(0, 1000) }),
    ...Array.from({ length: 495 }, (_, i) => tool(`tool_${i}`, { hints: i % 3 === 0 ? { readOnly: true } : i % 3 === 1 ? { destructive: true } : {} })),
  ];
}

function posthogTools(): ConnectionTool[] {
  const [dashboards, insights, flags, projects] = POSTHOG_ROWS;
  return POSTHOG_ROWS.flatMap((row) =>
    row.tools.flatMap((name, i) => {
      if (row === dashboards) return [tool(name, i ? { mode: "ask", status: "ask" } : allowed)];
      if (row === insights) return [tool(name, { mode: "allow", status: "changed" })];
      if (row === flags) return i === 0 ? [tool(name, { status: "blocked" })] : i === 1 ? [] : [tool(name, allowed)];
      return [tool(name, row === projects ? { status: "blocked" } : {})];
    }),
  );
}

function changedPosthogTools(): ConnectionTool[] {
  const [dashboards, , , , , charts] = POSTHOG_ROWS;
  return POSTHOG_ROWS.flatMap((row) => {
    const changed = { mode: row === dashboards ? "ask" : "allow", status: "changed" } as const;
    const count = row === charts ? row.tools.length - 1 : 2;
    return row.tools.map((name, i) => tool(name, i < count ? changed : allowed));
  });
}

const states = (): Connection[] => [
  connection("cn-posthog", "PostHog", { service: "posthog", url: "https://mcp.posthog.com/mcp?mode=tools" }),
  connection("cn-changed", "PostHog, changed tools", { service: "posthog", url: "https://mcp.posthog.com/mcp?mode=tools" }),
  connection("cn-other", "tools.example.com"),
  connection("cn-changed-tool", "changed-tool.example.com"),
  connection("cn-header", "header.example.com", { keyHeader: "X-API-Key" }),
  connection("cn-waiting", "waiting.example.com", { state: "waiting", keyPending: true }),
  connection("cn-rejected", "rejected.example.com", { state: "key_failed", failure: failed("rejected_key") }),
  connection("cn-unreachable", "unreachable.example.com", { state: "key_failed", failure: failed("unreachable") }),
  connection("cn-private", "tools.internal.example", { url: "http://tools.internal.example/mcp", state: "key_failed", failure: failed("private_network") }),
  connection("cn-replace", "replace.example.com", { failure: failed("rejected_key") }),
  connection("cn-lost", "lost.example.com", { state: "key_failed", failure: failed("bad_seal") }),
  connection("cn-lost-new", "lost-new.example.com", { failure: failed("bad_seal") }),
  connection("cn-leaving", "leaving.example.com", { state: "disconnecting" }),
];

const later = () => new Date(Date.now() + 30 * 60_000).toISOString();
const offer = (attemptId = "ch-demo", privateOrigin?: string): ConnectionSignIn => ({
  attemptId,
  authorizeUrl: "https://login.example.com/authorize?state=demo",
  issuer: "https://login.example.com",
  tokenOrigin: "https://token.example.com",
  expiresAt: later(),
  ...(privateOrigin ? { privateOrigin } : {}),
});
const signing = (id: string, over: Partial<Connection>) =>
  connection(`cn-si-${id}`, `${id}.example.com`, { auth: "oauth", keyHeader: undefined, state: "needs_sign_in", ...over });

const answered = (code: string) => `the sign-in server refused the token request (${code})`;
const failedWith = (id: string, message: string, reason: "sign_in_refused" | "stale_sign_in" = "sign_in_refused") =>
  signing(id, { failure: { reason, message, at: AT } });
const causeStates = (): Connection[] => [
  {
    ...failedWith("google-client", answered("invalid_client")),
    name: "Google, wrong client",
    service: "google",
    url: googleConnectionUrl({ gmail: "read", calendar: "read" }),
  },
  failedWith("client", answered("invalid_client")),
  failedWith("refused", answered("invalid_scope")),
  failedWith("trouble", answered("HTTP 503")),
  failedWith("unusable", SIGN_IN_ANSWER_UNUSABLE),
  failedWith("not-set-up", SIGN_IN_NOT_SET_UP),
  failedWith("other-address", "that address is from another sign-in", "stale_sign_in"),
  failedWith("code-spent", "the sign-in code is used or has expired", "stale_sign_in"),
  failedWith("closed", SIGN_IN_NOT_OPEN, "stale_sign_in"),
  failedWith("silent", SIGN_IN_UNANSWERED, "stale_sign_in"),
];

const signInStates = (): Connection[] => [
  signing("asking", { state: "waiting", signInPending: "start" }),
  signing("ready", { signIn: offer() }),
  signing("checking", { state: "waiting", signInPending: "finish" }),
  signing("connected", { state: "connected" }),
  signing("again", { state: "connected", signIn: offer() }),
  signing("needs", {}),
  signing("off", { state: "off" }),
  signing("leaving", { state: "off", signOutPending: true }),
  signing("stale", { failure: failed("stale_sign_in") }),
  signing("wrong", { signIn: offer(), failure: failed("wrong_address") }),
  signing("private", { url: "http://tools.internal.example/mcp", failure: failed("private_network") }),
  signing("revoke", { state: "off", failure: failed("revoke_failed") }),
];

const made = new Map<string, ConnectionsApi>();

export function demoConnections(scenario: string): ConnectionsApi {
  const existing = made.get(scenario);
  if (existing) return existing;
  if (scenario.startsWith("helper")) {
    const api = helperDemo(scenario, `demo:${scenario}:`);
    made.set(scenario, api);
    return api;
  }
  let rows = scenario === "empty" || scenario === "nokey" ? [] : [...states(), ...signInStates(), ...causeStates()];
  const tools: Record<string, ConnectionTool[]> = {
    "cn-posthog": posthogTools(),
    "cn-changed": changedPosthogTools(),
    "cn-other": otherTools(),
    "cn-replace": otherTools().slice(0, 3),
    "cn-changed-tool": [tool("search_notes", { description: "Searches notes and can now also share them.", mode: "allow", status: "changed" })],
    "cn-header": otherTools().slice(0, 1),
  };
  let planted = false;
  for (const id of ["cn-si-connected", "cn-si-again"]) tools[id] = [tool("read_notes", { hints: { readOnly: true }, ...allowed })];
  const find = (id: string) => rows.find((c) => c.id === id)!;
  const change = (id: string, over: Partial<Connection>) => {
    rows = rows.map((c) => (c.id === id ? { ...c, ...over } : c));
    return { connection: find(id) };
  };
  const answers = new Map<string, { at: number; apply: () => void }>();
  const answer = (id: string, apply: () => void) => answers.set(id, { at: Date.now() + 2000, apply });
  const settle = () => {
    for (const [id, a] of answers) {
      if (a.at > Date.now()) continue;
      answers.delete(id);
      a.apply();
    }
  };
  const start = (id: string, attemptId: string, privateOrigin?: string) =>
    answer(id, () =>
      change(id, {
        signInPending: undefined,
        signIn: offer(attemptId, privateOrigin),
        ...(find(id).state === "connected" ? {} : { state: "needs_sign_in" }),
      }),
    );
  const api: ConnectionsApi = {
    list: async ({ path }) => {
      if (scenario === "changed" && !planted) window.localStorage.setItem(`wolfpack:connection-key:demo:changed:${path.name}`, "0000000000000000");
      planted = true;
      settle();
      const wolfKey = { publicKey: `CQ${"A".repeat(41)}`, fingerprint: "0000000000000000", registeredAt: AT };
      return { connections: rows, ...(scenario === "nokey" ? {} : { wolfKey }) };
    },
    get: async ({ path }) => {
      settle();
      const list = tools[path.id] ?? [];
      return {
        connection: find(path.id),
        tools: list,
        total: list.length,
        next: null,
        capturedAt: list.length ? AT : null,
        ...(path.id === "cn-other" ? { omitted: 12 } : {}),
      };
    },
    create: async ({ body }) => {
      if (body.auth === "oauth") {
        const made = signing(body.id, { id: body.id, name: body.name, url: body.url, state: "waiting", signInPending: "start" });
        rows = [...rows, made];
        start(body.id, body.changeId, body.privateOrigin);
        return { connection: made };
      }
      const c = connection(body.id, body.name, {
        service: body.service,
        url: body.url,
        keyHeader: body.keyHeader,
        state: "waiting",
        keyPending: true,
      });
      rows = [...rows, c];
      return { connection: c };
    },
    replaceKey: async ({ path }) => {
      rows = rows.map((c) => (c.id === path.id ? { ...c, state: "waiting", keyPending: true, failure: undefined } : c));
      return { connection: find(path.id) };
    },
    startSignIn: async ({ path, body }) => {
      start(path.id, body.changeId, body.privateOrigin);
      const state = find(path.id).state === "connected" ? "connected" : "waiting";
      return change(path.id, { state, signInPending: "start", signIn: undefined, failure: undefined });
    },
    finishSignIn: async ({ path }) => {
      answer(path.id, () => {
        change(path.id, { state: "connected", signInPending: undefined, signIn: undefined });
        tools[path.id] ??= [tool("read_notes", { hints: { readOnly: true } })];
      });
      const state = find(path.id).state === "connected" ? "connected" : "waiting";
      return change(path.id, { state, signInPending: "finish", failure: undefined });
    },
    signOut: async ({ path }) => {
      answers.delete(path.id);
      delete tools[path.id];
      answer(`${path.id}:out`, () => change(path.id, { signOutPending: undefined }));
      return change(path.id, { state: "off", signOutPending: true, signInPending: undefined, signIn: undefined, failure: undefined });
    },
    disconnect: async ({ path }) => {
      rows = rows.map((c) => (c.id === path.id ? { ...c, state: "disconnecting" } : c));
      return { connection: find(path.id) };
    },
    setRules: async ({ path, body }) => {
      tools[path.id] = (tools[path.id] ?? []).map((t) => {
        const rule = body.rules.find((r) => r.tool === t.name);
        const status = rule?.mode === "allow" ? "allowed" : rule?.mode;
        return !rule || !status || t.status === "blocked" ? t : { ...t, mode: rule.mode, status };
      });
      return { ok: true };
    },
  };
  made.set(scenario, api);
  return api;
}
