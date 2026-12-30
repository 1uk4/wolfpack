import type { Connection, ConnectionFailureReason, ConnectionTool } from "@wolfpack/protocol";
import { hashRoute } from "../../../shared/manifest";

export const POSTHOG_URL = "https://mcp.posthog.com/mcp?mode=tools";

export const NOT_PROTECTED = "This wolf's shell can read this key. So can other wolves on this computer that run as the same user.";

export const FAILURE_TEXT: Record<ConnectionFailureReason, string> = {
  bad_seal: "The wolf could not open the sealed key. Enter the key again.",
  replay:
    "The wolf refused this key as expired, already used or out of order. Enter it again while the wolf is online: it must arrive within 5 minutes. If this keeps happening, check the clock on this computer and on the wolf's.",
  rejected_key: "The service did not accept the key.",
  unreachable: "The wolf could not reach the service. Check that the service is running and the address is right.",
  private_network: "This service is on your own network and needs your approval.",
  address_refused: "This address is never allowed. It points at the wolf's own computer or at a metadata address.",
  not_a_service: "The address did not answer like a tool service.",
  store_failed: "The wolf could not save the key file.",
  stale_sign_in: "That address is from an older sign-in.",
  sign_in_refused: "The service refused the sign-in.",
  wrong_address: "That is not the address the sign-in ends on.",
  wrong_permissions: "The service did not grant the permissions that are needed.",
  no_registration: "This service does not let wolfpack register itself.",
  revoke_failed: "The service did not confirm the sign-out. The wolf deleted its copy.",
};

export const SIGN_IN_NOT_PROTECTED = NOT_PROTECTED.replace("this key", "this sign-in");

export const SIGN_IN_FAILURE_TEXT: Record<ConnectionFailureReason, string> = {
  ...FAILURE_TEXT,
  bad_seal: "The wolf could not open the sealed address. Sign in again.",
  replay:
    "The wolf refused this sign-in as expired, already used or out of order. Sign in again while the wolf is online. If this keeps happening, check the clock on this computer and on the wolf's.",
  rejected_key: "The service did not accept the sign-in.",
  store_failed: "The wolf could not save the sign-in.",
};

export function connectionChip(c: Connection): { tone: "ok" | "warn" | "bad"; text: string } {
  if (c.state === "disconnecting") return { tone: "warn", text: "Disconnect pending" };
  if (c.state === "off") return { tone: "warn", text: "Off" };
  if (c.state === "needs_sign_in") return { tone: "warn", text: c.failure?.reason === "private_network" ? "Needs approval" : "Needs sign-in" };
  if (c.state === "waiting") return { tone: "warn", text: "Waiting for the wolf" };
  if (c.state === "key_failed") return { tone: "bad", text: c.failure?.reason === "private_network" ? "Needs approval" : "Key failed" };
  if (c.keyPending) return { tone: "warn", text: "Checking new key" };
  return c.failure && c.auth === "key" ? { tone: "warn", text: "New key failed" } : { tone: "ok", text: "Connected" };
}

export const isPending = (c: Connection): boolean =>
  c.keyPending || c.signInPending !== undefined || c.signOutPending === true || c.state === "waiting" || c.state === "disconnecting";

export const TOOL_GROUPS = ["Says it only reads", "Says it can delete or destroy", "Other or unsaid"] as const;

export function toolGroup(t: ConnectionTool): (typeof TOOL_GROUPS)[number] {
  if (t.hints?.destructive === true) return TOOL_GROUPS[1];
  return t.hints?.readOnly === true ? TOOL_GROUPS[0] : TOOL_GROUPS[2];
}

export const demoScenario = (query: URLSearchParams): string | null => (process.env.NODE_ENV === "production" ? null : query.get("demo"));

export function connectionsHref(path: string, query: URLSearchParams, to: Record<string, string>): string {
  const kept: Record<string, string> = {};
  for (const name of ["page", "section", "wolf"]) {
    const v = query.get(name);
    if (v !== null) kept[name] = v;
  }
  const demo = demoScenario(query);
  if (demo !== null) kept.demo = demo;
  return hashRoute(path, { ...kept, ...to });
}

const remembered = new Map<string, string>();
export function recall(name: string): string | undefined {
  try {
    return window.localStorage.getItem(name) ?? remembered.get(name);
  } catch {
    return remembered.get(name);
  }
}
export function remember(name: string, fingerprint: string): void {
  remembered.set(name, fingerprint);
  try {
    window.localStorage.setItem(name, fingerprint);
  } catch {
    return;
  }
}
