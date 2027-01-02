import { googleBlocks, type Connection, type ServiceBlock, type ToolAsk, type ToolAskAction, type ToolAskState } from "@wolfpack/protocol";
import { HubError } from "../../server/errors.js";

export type StoredToolAsk = {
  ask: ToolAsk;
  rule: "allow" | "ask";
  decidedBy?: { device: string; actor: string };
  claimedAt?: string;
  /** A claimed call that stopped being acceptable: no claim of it succeeds again. */
  revoked?: string;
  /** `unknown` because no result came in time, so a late result may still replace it. */
  hubUnknown?: true;
  retired?: true;
  helper?: HelperAsk;
};

type HelperAsk = {
  helperId: string;
  user: string;
  address: string;
  expiresAt: number;
  signed?: true;
  told?: true;
};

export type CurrentTool = {
  state: Connection["state"];
  hasKey: boolean;
  keyPending: boolean;
  service: Connection["service"];
  origin: string;
  rule?: { mode: "allow" | "ask"; hash: string };
  published?: string;
  held?: string | undefined;
  keyGeneration?: string | undefined;
};

export const conflict = (m: string) => new HubError("conflict", m);
export const invalid = (m: string) => new HubError("invalid_request", m);
export const blocked = (a: ToolAskAction, blocks: ServiceBlock[] | undefined) =>
  (a.service === "google" ? googleBlocks(blocks ?? []) : (blocks ?? [])).some(
    (b) => (b.service === a.service || b.service === a.origin) && (b.tool === undefined || b.tool === a.tool),
  );
export const waiting = (state: ToolAskState) => state === "pending" || state === "approved";
export const open = (state: ToolAskState) => waiting(state) || state === "sending";

export function unready(now: CurrentTool | undefined): string | undefined {
  if (now?.state !== "connected" || !now.hasKey) return "that service is not connected";
  if (now.held) return now.held;
  return now.keyPending ? "a new key is waiting for the wolf" : undefined;
}

export function fileable(
  now: CurrentTool | undefined,
  call: { service: Connection["service"]; origin: string; definition: string },
  needs: { mode?: "ask"; refusal: string },
): CurrentTool & { rule: NonNullable<CurrentTool["rule"]> } {
  const why = unready(now);
  if (!now || why) throw conflict(why ?? "that service is not connected");
  if (now.service !== call.service || now.origin !== call.origin) throw conflict("the action does not name that connection's service");
  const { rule } = now;
  if (!rule || (needs.mode && rule.mode !== needs.mode)) throw conflict(needs.refusal);
  if (now.published !== call.definition || rule.hash !== call.definition) throw conflict("that tool's definition has changed");
  return { ...now, rule };
}
