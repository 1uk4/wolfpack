import { keyCodeOf } from "@wolfpack/protocol/helper";
import type { Connection, ConnectionKind, HelperRefusalCode, ListConnectionsResponse, ServiceBlock } from "@wolfpack/protocol";

/** Word for word from the owner; change only with the owner. */
export const PROMISE_WIDER = "No wider access to connections in the helper without confirmation on the computer.";
export const PROMISE_ADMIN = "This only protects when the wolf's account has no administrator rights.";

export const KEPT_OUTSIDE =
  "Not protected: the key is kept outside the wolf's account. Wolfpack hasn't checked whether this computer really keeps the wolf away from it.";

export const READABLE_LABEL = "Not protected (this key was readable by the wolf)";

export const REPLACED_COMMAND = "/usr/local/lib/wolfpack-helper/confirm replaced";

export const HELPER_LIMITS = [
  "A wolf's shell can use this connection directly, so rules for loops and sub-agents don't hold there.",
  "The helper still uses the key to read the tool list while all tools are Off.",
  "Ask first relies on your owner login: you approve each call here, not on the computer.",
  "Google connections stay with the wolf.",
];

export const STATUS_COMMAND = "/usr/local/lib/wolfpack-helper/node /usr/local/lib/wolfpack-helper/install.mjs status";

export const REMOVE_COMMAND = "/usr/local/lib/wolfpack-helper/confirm disconnect";

// Controls, format and direction marks, unusual spaces and characters that draw nothing. Newline, tab and space stay.
const HIDDEN = /(?![\n\t ])[\p{C}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const code = (c: string): string => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;
export const visible = (text: string): string => text.replace(/\r\n/g, "\n").replace(HIDDEN, code);
export const shownAddress = (url: string): string => visible(URL.canParse(url) ? new URL(url).href : url);
export const notSaved = (reason: string): string => `Not saved: ${visible(reason)}.`;

/** As the helper judges it: at least 8 characters, and only characters a header can carry (printable ASCII). */
export const keyProblem = (key: string): string | null =>
  key.length >= 8 && /^[\x20-\x7e]*$/.test(key)
    ? null
    : "Check the key: it needs at least 8 characters, without line breaks, accents or other special characters.";

/** The hub's `serviceFor`: the kind is part of the seal, so it must be the one the hub signs. */
export function serviceKind(kind: ConnectionKind, url: string): ConnectionKind {
  const { hostname } = new URL(url);
  return hostname === "posthog.com" || hostname.endsWith(".posthog.com") ? "posthog" : kind;
}

export async function ownKeyCode(sealed: string): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(sealed)));
  return keyCodeOf(Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(""));
}
export const keyCodeName = (demo: string | null, wolf: string, id: string): string => `wolfpack:key-code:${demo ? `demo:${demo}:` : ""}${wolf}:${id}`;

export const movable = (c: Connection): boolean => c.auth === "key" && c.service !== "google" && c.runsOn !== "helper" && c.state !== "disconnecting";

export const ownSetupWaits = (h: NonNullable<ListConnectionsResponse["helper"]>): boolean => h.pendingEnrolment?.enrolledAt === h.enrolledAt;

export const helperGone = (c: Connection): boolean => c.protection?.reasons.includes("helper-not-set-up") ?? false;
export const helperUnreadable = (c: Connection): boolean => c.protection?.reasons.includes("helper-record-unreadable") ?? false;
export const orphaned = (c: Connection): boolean => helperGone(c) || helperUnreadable(c);

/** What happened, and the advice. "while-leaving" advice still shows on a connection that is only leaving. No advice shows where the helper is lost. */
const REFUSALS: Record<HelperRefusalCode, [happened: string, advice?: string, kept?: "while-leaving"]> = {
  expired: ["The change was not confirmed in time."],
  rejected: ["The change was rejected on the computer."],
  superseded: ["A newer change replaced this one."],
  "computer-changed": ["The settings on the computer changed, so this change was dropped.", "Make it again if you still want it."],
  "unusable-key": ["The helper can't use the key, or its header name.", "Check the key: the helper can't use it, or its header name."],
  "key-does-not-fit": ["The key was sealed for other settings.", "Type the key again."],
  "key-does-not-match": ["The key that arrived is not the one that was signed.", "Type the key again."],
  "key-unopened": ["The helper could not open the key.", "Type the key again."],
  "not-connected": ["The helper has no key for this connection.", "Type the key again."],
  "too-many-waiting": ["Too many changes wait on the computer.", "Confirm or reject them there, then try again."],
  "no-spare": ["The helper has no room to take this change safely.", "Check the computer's disk.", "while-leaving"],
  unsaved: ["The helper could not save the change."],
  "not-ready": ["The helper was not ready.", "Try again."],
  unsupported: ["The helper on that computer can't do this yet.", "Update it.", "while-leaving"],
  "user-not-listed": ["The helper does not serve this Linux user.", "Set the helper up again."],
  "other-wolves": ["The list of wolves on the computer has changed.", "Set the helper up again."],
  "other-host": ["The change was made for another computer."],
  "other-helper": ["The change was made for another helper."],
  "bad-signature": ["The helper does not accept the hub's signature.", "Set the helper up again."],
  "issued-in-future": ["The clocks of the hub and the computer differ.", "Check them.", "while-leaving"],
  "lifetime-too-long": ["The clocks of the hub and the computer differ.", "Check them.", "while-leaving"],
  "change-used": ["The helper has seen this change before."],
  "wrong-version": ["The helper and the hub were out of step.", "Try again."],
  "too-large": ["The change is too large for the helper."],
  internal: ["The helper had an internal error.", "Try again."],
  "not-canonical": ["The helper could not read the change.", "Update the hub and the helper, then try again."],
  "bad-statement": ["The helper could not read the change.", "Update the hub and the helper, then try again."],
  "no-such-ask": ["That change no longer waits on the computer.", "Make it again if you still want it."],
};
// Codes come from another program, possibly a newer one: an unknown one still reads.
export const refusalOf = (code: string, without?: "leaving" | "lost"): string => {
  if (!Object.hasOwn(REFUSALS, code)) return `The helper did not apply the last change (code: ${visible(code)}).`;
  const [happened, advice, kept] = REFUSALS[code as HelperRefusalCode];
  if (!advice || (without && (without === "lost" || !kept))) return happened;
  return code === "unusable-key" ? advice : `${happened} ${advice}`;
};

/** What to do after a change lapsed. */
export function askAgain(c: Connection): string {
  if (c.helperRefusal !== "expired" && c.helperRefusal !== "rejected") return "";
  return c.helperRefused === "rules" ? "To give more access, choose the setting again." : "Type the key again.";
}

const NOT_REFUSED = ["expired", "superseded", "computer-changed"];

export function refusalTitle(c: Connection): string {
  const refused = !NOT_REFUSED.includes(c.helperRefusal ?? "");
  if (c.helperRefused === "rules") return refused ? "The tool rules were refused" : "The tool rules were not applied";
  return refused ? "The key was refused" : "The key was not applied";
}

export const earlierKeyInUse = (c: Connection): boolean => c.helperRefused === "key" && c.state === "connected" && c.helperRefusal !== "expired" && !c.waiting;

export const EARLIER_ACCESS = "An Off or Ask first that the computer has not taken is not in force yet. Check each tool below.";

export const CATALOGUE_FAILED: Record<NonNullable<Connection["catalogueFailed"]>, string> = {
  too_large: "The service's tool list is too large for the helper (over 1 MiB or 1000 tools): have the service offer fewer tools.",
  not_reachable: "The helper could not read the tool list: check the key, and that the service runs at this address.",
  busy: "The helper was too busy to read the tool list and will try again, so wait a little.",
};

export const shownTime = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const REASONS: Record<string, string> = {
  "helper-not-reporting": "The helper has not reported lately",
  "helper-version-went-back": "The helper went back to an earlier state",
  "helper-block-not-taken": "The helper could not take one of the pack's blocks",
  "helper-blocks-not-applied": "The pack's blocks are not applied on the computer",
  "helper-record-unreadable": "The hub can't read its record of the helper",
  "helper-not-set-up": "The helper that held this key is no longer set up here",
  "helper-may-still-hold-key": "The computer may still hold the key",
};
export const reasonText = (code: string): string => (Object.hasOwn(REASONS, code) ? REASONS[code]! : `Another finding (code: ${visible(code)})`);

export const blockName = (b: ServiceBlock): string => visible(b.tool ? `${b.tool} (${b.service})` : b.service);

/** The computer may hold a key that the hub can no longer take away. */
export const maybeHeld = (c: Connection): boolean =>
  (c.state === "disconnecting" && (c.failure?.reason === "revoke_failed" || orphaned(c))) ||
  (c.protection?.reasons.some((r) => r === "helper-may-still-hold-key" || r === "helper-not-set-up") ?? false);
