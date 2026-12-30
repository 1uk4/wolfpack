import type { Connection, ConnectionTool } from "@wolfpack/protocol";
import type { ConnectionsApi } from "../../../shared/query/connections-service";
import { POSTHOG_ROWS } from "./posthog-rows";

const AT = "2026-01-01T00:00:00.000Z";
const connection = (id: string, name: string, over: Partial<Connection> = {}): Connection => ({
  id,
  wolf: "demo",
  service: "other",
  name,
  url: `https://${name}/mcp`,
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
  connection("cn-leaving", "leaving.example.com", { state: "disconnecting" }),
];

const made = new Map<string, ConnectionsApi>();

export function demoConnections(scenario: string): ConnectionsApi {
  const existing = made.get(scenario);
  if (existing) return existing;
  let rows = scenario === "empty" || scenario === "nokey" ? [] : states();
  const tools: Record<string, ConnectionTool[]> = {
    "cn-posthog": posthogTools(),
    "cn-changed": changedPosthogTools(),
    "cn-other": otherTools(),
    "cn-replace": otherTools().slice(0, 3),
    "cn-changed-tool": [tool("search_notes", { description: "Searches notes and can now also share them.", mode: "allow", status: "changed" })],
    "cn-header": otherTools().slice(0, 1),
  };
  let planted = false;
  const find = (id: string) => rows.find((c) => c.id === id)!;
  const api: ConnectionsApi = {
    list: async ({ path }) => {
      if (scenario === "changed" && !planted) window.localStorage.setItem(`wolfpack:connection-key:demo:changed:${path.name}`, "0000000000000000");
      planted = true;
      const wolfKey = { publicKey: `CQ${"A".repeat(41)}`, fingerprint: "0000000000000000", registeredAt: AT };
      return { connections: rows, ...(scenario === "nokey" ? {} : { wolfKey }) };
    },
    get: async ({ path }) => {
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
      const c = connection(body.id, body.name, { service: body.service, url: body.url, keyHeader: body.keyHeader, state: "waiting", keyPending: true });
      rows = [...rows, c];
      return { connection: c };
    },
    replaceKey: async ({ path }) => {
      rows = rows.map((c) => (c.id === path.id ? { ...c, state: "waiting", keyPending: true, failure: undefined } : c));
      return { connection: find(path.id) };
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
