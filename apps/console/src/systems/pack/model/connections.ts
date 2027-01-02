import { signInFailureCause, type Connection, type ConnectionFailureReason, type ConnectionTool, type SignInFailureCause } from "@wolfpack/protocol";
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
  not_a_service: "The sign-in with this service could not be completed. Sign in again. If it keeps failing, check the service and its sign-in settings.",
  store_failed: "The wolf could not save the sign-in.",
};

type Failed = NonNullable<Connection["failure"]>;

const PASTE_AGAIN = "Sign in again, then paste the new address.";
const STALE_SIGN_IN: Partial<Record<SignInFailureCause["kind"], { title: string; next: string }>> = {
  other_address: { title: "That address is from another sign-in.", next: PASTE_AGAIN },
  code_spent: { title: "That sign-in code was already used or has expired.", next: "Sign in again, then paste the new address right away." },
  not_open: { title: "The wolf no longer has that sign-in open.", next: `It may have restarted, or the sign-in took too long. ${PASTE_AGAIN}` },
  unanswered: { title: "The wolf did not answer in time.", next: "Check that it is online, then sign in again." },
};

export function staleSignIn(failure: Failed | undefined): { title: string; next: string } {
  const cause = failure?.reason === "stale_sign_in" ? signInFailureCause(failure) : undefined;
  return (cause && STALE_SIGN_IN[cause.kind]) ?? { title: SIGN_IN_FAILURE_TEXT.stale_sign_in, next: PASTE_AGAIN };
}

export function signInFailureText(failure: Failed, google: boolean): string {
  const cause = signInFailureCause(failure);
  if (failure.reason === "stale_sign_in") {
    const { title, next } = staleSignIn(failure);
    return `${title} ${next}`;
  }
  switch (cause?.kind) {
    case "client_refused":
      return google
        ? "Google did not accept the Client ID or Secret. Both must come from the same client in your Google project."
        : "The service did not accept wolfpack's registration. Sign in again to register anew. If that fails too, disconnect this service and add it with a key.";
    case "refused":
      return `The sign-in server refused the sign-in${cause.code ? ` (code: ${cause.code})` : ""}. Sign in again. If it keeps failing, check the sign-in settings at the service.`;
    case "trouble":
      return "The sign-in server is having trouble. Try again later.";
    case "unusable":
      return "The sign-in server's answer could not be used. Sign in again. If it keeps failing, this service may not work with wolfpack.";
    case "not_set_up":
      return "Wolfpack could not set up a sign-in with this service. Check the address and that the service offers sign-in, or use a key.";
    default:
      return SIGN_IN_FAILURE_TEXT[failure.reason];
  }
}

export function connectionChip(c: Connection): { tone: "ok" | "warn" | "bad"; text: string } {
  const helper = c.runsOn === "helper";
  if (c.state === "disconnecting") return { tone: "warn", text: helper ? "Disconnecting" : "Disconnect pending" };
  if (helper && c.protection?.reasons.includes("helper-not-set-up")) return { tone: "warn", text: "Helper not set up" };
  if (helper && c.protection?.reasons.includes("helper-record-unreadable")) return { tone: "warn", text: "Helper record unreadable" };
  if (c.movedFrom && c.keyPending) return { tone: "warn", text: "Waiting for the wolf" };
  if (helper && c.waiting) return { tone: "warn", text: "Waiting for confirmation" };
  if (helper && c.helperRefusal) return { tone: c.state === "connected" ? "warn" : "bad", text: "Not applied" };
  if (helper && (c.keyPending || c.state === "waiting")) return { tone: "warn", text: "Waiting for the computer" };
  if (c.state === "off") return { tone: "warn", text: "Off" };
  if (c.state === "needs_sign_in") return { tone: "warn", text: c.failure?.reason === "private_network" ? "Needs approval" : "Needs sign-in" };
  if (c.state === "waiting") return { tone: "warn", text: "Waiting for the wolf" };
  if (c.state === "key_failed") return { tone: "bad", text: c.failure?.reason === "private_network" ? "Needs approval" : "Key failed" };
  if (c.keyPending) return { tone: "warn", text: "Checking new key" };
  if (c.failure && c.auth === "key") return { tone: "warn", text: "New key failed" };
  if (helper && c.protection?.reasons.includes("helper-version-went-back")) return { tone: "warn", text: "Helper went back" };
  if (helper && c.protection?.reasons.includes("helper-not-reporting")) return { tone: "warn", text: "Helper not reporting" };
  return { tone: "ok", text: "Connected" };
}

export function isPending(c: Connection): boolean {
  if (c.runsOn === "helper" && c.state === "disconnecting" && c.failure?.reason === "revoke_failed") return false;
  return (
    c.keyPending || c.waiting === true || c.signInPending !== undefined || c.signOutPending === true || c.state === "waiting" || c.state === "disconnecting"
  );
}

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
export function forget(name: string): void {
  remembered.delete(name);
  try {
    window.localStorage.removeItem(name);
  } catch {
    return;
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
