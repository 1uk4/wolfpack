"use client";
import { GOOGLE_NO_PROJECT, type Connection, type ConnectionSignIn, type ConnectionTool, type Permissions } from "@wolfpack/protocol";
import { useMemo, useState, type ReactNode } from "react";
import { Select } from "../../../../shared/ui/form";
import { Button } from "../../../../shared/ui/page";
import { ConnectionsStandIn } from "../../hooks";
import type { ConnectionsApi } from "../../../../shared/query/connections-service";
import { GOOGLE_TOOL_GROUPS } from "../../model/google";
import { CreateFailed } from "./google-connect";
import { ServiceScreen } from "./service";

const AT = "2026-01-01T00:00:00.000Z";
const scopes = (...names: string[]) => names.map((n) => `https://www.googleapis.com/auth/${n}`);
const ASKED = scopes("gmail.readonly", "gmail.drafts", "calendar.events.owned");

interface State {
  over?: Partial<Connection>;
  offline?: boolean;
  loading?: boolean;
}

const offer = (): ConnectionSignIn => ({
  attemptId: "ch-example",
  authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=example",
  issuer: "https://accounts.google.com",
  tokenOrigin: "https://oauth2.googleapis.com",
  expiresAt: "2999-01-01T00:00:00.000Z",
});

const refused = (granted: string[] | undefined, older: boolean): State => {
  const permissions: Permissions = { requested: ASKED, ...(granted ? { granted } : {}) };
  return { over: { state: older ? "connected" : "needs_sign_in", failure: { reason: "wrong_permissions", permissions, at: AT } } };
};
const differences = {
  "Permissions missing": scopes("gmail.readonly"),
  "Extra permissions": [...ASKED, ...scopes("drive")],
  "Permissions not listed": undefined,
};

const STATES: Record<string, State> = {
  Connected: {},
  "Needs sign-in": { over: { state: "needs_sign_in" } },
  "Sign-in ready": { over: { state: "needs_sign_in", signIn: offer() } },
  ...Object.fromEntries(
    Object.entries(differences).flatMap(([name, granted]) => [
      [name, refused(granted, false)],
      [`${name}, older sign-in works`, refused(granted, true)],
    ]),
  ),
  "No project on the hub": { over: { state: "needs_sign_in", failure: { reason: "address_refused", message: GOOGLE_NO_PROJECT, at: AT } } },
  "Shared with other wolves (press Disconnect)": { over: { googleShared: true } },
  "Only this wolf (press Disconnect)": {},
  Offline: { offline: true },
  Loading: { loading: true },
};

const never = () => new Promise<never>(() => {});

function standIn(name: string, { over, offline, loading }: State) {
  const connection: Connection = {
    id: "cn-example",
    wolf: "example",
    service: "google",
    name: "Google",
    url: "https://www.googleapis.com/?gmail=draft&calendar=move",
    auth: "oauth",
    state: "connected",
    keyPending: false,
    updatedAt: AT,
    ...over,
  };
  let tools: ConnectionTool[] = GOOGLE_TOOL_GROUPS.flatMap((g) => Object.keys(g.tools)).map((tool) => {
    const mode = tool === "delete_event" ? "off" : tool === "invite_people" ? "ask" : "allow";
    return { name: tool, hash: "sha256:0000000000000000", schemaBytes: 10, mode, status: mode === "allow" ? "allowed" : mode };
  });
  const reply = async () => ({ connection });
  const api = {
    get: loading ? never : async () => ({ connection, tools, total: tools.length, next: null, capturedAt: AT }),
    setRules: async ({ body }: Parameters<ConnectionsApi["setRules"]>[0]) => {
      tools = tools.map((t) => {
        const rule = body.rules.find((r) => r.tool === t.name);
        return rule ? { ...t, mode: rule.mode, status: rule.mode === "allow" ? "allowed" : rule.mode } : t;
      });
      return { ok: true };
    },
    disconnect: reply,
    signOut: reply,
    startSignIn: reply,
    finishSignIn: reply,
  } as unknown as ConnectionsApi;
  const status = async () => ({ set: false as const });
  return { api, googleClient: { get: status, save: status, remove: status }, scope: `catalogue ${name}`, offline: offline === true };
}

export function GoogleServiceDemo(): ReactNode {
  const [state, setState] = useState("Connected");
  const value = useMemo(() => standIn(state, STATES[state]!), [state]);
  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <Select aria-label="Google connection state" value={state} onChange={(e) => setState(e.target.value)}>
        {Object.keys(STATES).map((s) => (
          <option key={s}>{s}</option>
        ))}
      </Select>
      <ConnectionsStandIn value={value}>
        <ServiceScreen
          key={state}
          wolf="example"
          id="cn-example"
          trust={{ state: "ok", publicKey: `CQ${"A".repeat(41)}`, fingerprint: "0000000000000000" }}
          helper={{ state: "none" }}
          fresh={false}
          listHref="#/design"
          replaceHref={() => "#/design"}
        />
      </ConnectionsStandIn>
      <p className="text-sm font-medium">When creating the connection fails</p>
      <CreateFailed title="Google was not connected." error="The hub did not answer." retry={() => {}} back={<Button onClick={() => {}}>Back</Button>} />
    </div>
  );
}
