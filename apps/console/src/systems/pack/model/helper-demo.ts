/** Example data: nothing is sent, and no state is "Protected". */
import type { Connection, ConnectionTool, ListConnectionsResponse } from "@wolfpack/protocol";
import { helperFingerprint } from "@wolfpack/client/browser";
import type { ConnectionsApi } from "../../../shared/query/connections-service";
import { forget } from "./connections";

const AT = "2026-01-01T00:00:00.000Z";
const CODE = "3f9a-0c41-77d2-b85e";
const PUBLIC_KEY = `CQ${"A".repeat(41)}`;

const held = (id: string, name: string, over: Partial<Connection> = {}): Connection => ({
  id: `cn-h-${id}`,
  wolf: "example",
  service: "other",
  name,
  url: `https://${id}.example.com/mcp`,
  auth: "key",
  keyHeader: "Authorization",
  runsOn: "helper",
  state: "connected",
  keyPending: false,
  protection: { state: "not-protected", reasons: [] },
  updatedAt: AT,
  ...over,
});
const failed = (reason: "revoke_failed" | "store_failed") => ({ reason, at: AT });

const rows = (): Connection[] => [
  held("ok", "In use"),
  held("new", "Compare the key code", { state: "waiting", waiting: true, keyPending: true, keyCode: CODE }),
  held("elsewhere", "Typed on another device", { state: "waiting", waiting: true, keyPending: true, keyCode: "1111-2222-3333-4444" }),
  held("rules", "A rule change waits", { waiting: true }),
  held("sent", "Sent, not fetched yet", { state: "waiting", keyPending: true }),
  held("expired", "Key change expired", { state: "key_failed", helperRefusal: "expired", helperRefused: "key" }),
  held("rejected", "Rule change rejected", { helperRefusal: "rejected", helperRefused: "rules" }),
  held("unusable", "Key not usable", { state: "key_failed", helperRefusal: "unusable-key", helperRefused: "key" }),
  held("changed", "Computer changed", { helperRefusal: "computer-changed", helperRefused: "rules" }),
  held("lapsed", "Rule change not confirmed", { helperRefusal: "expired", helperRefused: "rules" }),
  held("quiet", "Helper not reporting", { protection: { state: "not-protected", reasons: ["helper-not-reporting"] } }),
  held("back", "Helper went back", { protection: { state: "not-protected", reasons: ["helper-version-went-back"] } }),
  held("big", "Tool list too large", { catalogueFailed: "too_large" }),
  held("silent", "Tool list not read", { catalogueFailed: "not_reachable" }),
  held("busy", "Helper busy, older list", { catalogueFailed: "busy" }),
  held("removed", "Removed on the computer", { state: "key_failed", failure: failed("store_failed") }),
  held("leaving", "Being disconnected", { state: "disconnecting", helperRefusal: "unsaved", helperRefused: "key" }),
  held("held", "Still on the computer", { state: "disconnecting", failure: failed("revoke_failed") }),
  held("moved", "Helper no longer set up", {
    protection: { state: "not-protected", reasons: ["helper-not-set-up", "helper-may-still-hold-key"] },
  }),
  held("gone-leaving", "Disconnecting, helper gone", {
    state: "disconnecting",
    helperRefusal: "unusable-key",
    helperRefused: "key",
    protection: { state: "not-protected", reasons: ["helper-not-set-up", "helper-may-still-hold-key"] },
  }),
  held("unreadable", "Helper record unreadable", {
    helperRefusal: "bad-signature",
    helperRefused: "rules",
    protection: { state: "not-protected", reasons: ["helper-record-unreadable"] },
  }),
  { ...held("own", "Ordinary connection"), runsOn: undefined, protection: undefined },
  { ...held("from", "Being moved"), runsOn: undefined, protection: undefined, state: "disconnecting" },
  held("moving", "Move waits for the wolf", { movedFrom: "cn-h-from", state: "waiting", keyPending: true, readableByWolf: true }),
  held("marked", "Key the wolf could read", { readableByWolf: true }),
  held("refused", "New key refused", { helperRefusal: "rejected", helperRefused: "key" }),
  held("posthog", "PostHog with a block on its way", { service: "posthog" }),
];

const tool = (name: string, over: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name,
  description: `Example tool ${name}.`,
  hints: { readOnly: true },
  hash: "sha256:0000000000000000",
  schemaBytes: 100,
  mode: "off",
  status: "off",
  ...over,
});
const tools = [
  tool("read_notes", { mode: "allow", status: "allowed" }),
  tool("search_notes", { pending: true }),
  tool("add_note", { mode: "ask", status: "ask" }),
  tool("share_note", { mode: "ask", status: "ask", pending: true }),
  tool("delete_note", { mode: "allow", status: "blocked" }),
  tool("send_\u202eeton", { description: "Sends a note.\u200b\u202e Hidden text." }),
];

const grouped = [tool("dashboards-get-all", { mode: "allow", status: "blocked" }), tool("dashboard-templates-list", { mode: "allow", status: "allowed" })];

export function helperDemo(scenario: string, prefix: string): ConnectionsApi {
  let all = rows();
  const find = (id: string) => ({ connection: all.find((c) => c.id === id)! });
  const change = (id: string, over: Partial<Connection>) => {
    all = all.map((c) => (c.id === id ? { ...c, ...over } : c));
    return find(id);
  };
  let planted = false;
  return {
    list: async ({ path }) => {
      if (!planted) {
        window.localStorage.setItem(`wolfpack:key-code:${prefix}${path.name}:cn-h-new`, CODE);
        const pin = scenario === "helper-changed" ? "0000-0000-0000-0000-0000-0000-0000-0000" : await helperFingerprint(PUBLIC_KEY);
        const pinName = `wolfpack:helper-key:${prefix}${path.name}`;
        if (scenario === "helper-new") forget(pinName);
        else window.localStorage.setItem(pinName, `${pin} wolves`);
        planted = true;
      }
      const response: ListConnectionsResponse = {
        connections: all,
        wolfKey: { publicKey: PUBLIC_KEY, fingerprint: "0000000000000000", registeredAt: AT },
        ...(scenario === "helper-unnamed"
          ? {}
          : {
              helper: {
                hostId: "example-host",
                user: "wolves",
                publicKey: PUBLIC_KEY,
                fingerprint: "0000000000000000",
                wolves: ["example", "second-example"],
                enrolledAt: AT,
                ...(scenario === "helper-new-key" ? { keyChanged: true as const } : {}),
                ...(scenario === "helper-pending" ? { pendingEnrolment: { enrolledAt: "2026-01-02T00:00:00.000Z", keyChanged: true as const } } : {}),
              },
            }),
        pendingBlocks: {
          added: [
            { service: "posthog", tool: "dashboards-get-all" },
            { service: "posthog", tool: "delete_feature_flag" },
            { service: "https://ok.example.com", tool: "delete_note" },
          ],
          removed: [],
          failed: true,
        },
      };
      return response;
    },
    get: async ({ path }) => {
      const plain = ["cn-h-ok", "cn-h-rejected", "cn-h-lapsed", "cn-h-changed", "cn-h-busy", "cn-h-marked", "cn-h-refused"].includes(path.id) ? tools : [];
      const list = path.id === "cn-h-posthog" ? grouped : plain;
      return { ...find(path.id), tools: list, total: list.length, next: null, capturedAt: list.length ? AT : null };
    },
    create: async ({ body }) => {
      const made = held(body.id, body.name, { id: body.id, url: body.url, state: "waiting", keyPending: true });
      const from = "movedFrom" in body ? body.movedFrom : undefined;
      if (from) change(from, { state: "disconnecting" });
      all = [
        ...all,
        "runsOn" in body && body.runsOn ? { ...made, ...(from ? { movedFrom: from, readableByWolf: true } : {}) } : { ...made, runsOn: undefined },
      ];
      return find(body.id);
    },
    replaceKey: async ({ path }) => change(path.id, { state: "waiting", keyPending: true, helperRefusal: undefined, failure: undefined }),
    disconnect: async ({ path }) => {
      const before = find(path.id);
      const after = change(path.id, { state: "disconnecting" });
      if (before.connection.failure?.reason === "revoke_failed") all = all.filter((c) => c.id !== path.id);
      return after;
    },
    setRules: async () => ({ ok: true }),
    startSignIn: async ({ path }) => find(path.id),
    finishSignIn: async ({ path }) => find(path.id),
    signOut: async ({ path }) => find(path.id),
  };
}
