/**
 * Chat use off for the provider a turn runs on (Settings → Connections). Read per call, from the key-uses file beside the local key file.
 * A tier with no known provider resolves to every provider the wolf uses (or every chat-capable one), so an unset map never bypasses the switch.
 */
import { keys as keysPort } from "../adapters/keys.js";
import type { ThreadTier } from "@wolfpack/protocol";
import { providersInUse } from "./thread-model-resolve.js";

export interface ChatBlockOpts {
  tierProviders?: Partial<Record<ThreadTier, string>>;
  env?: NodeJS.ProcessEnv;
}

/** The named refusal when chat is off for the tier's provider, else undefined. */
export function chatBlockFor(opts: ChatBlockOpts, tier: ThreadTier): string | undefined {
  const { isUseOn, offMessage, keyUsesFileFor, readKeyUses, PROVIDERS } = keysPort();
  const env = opts.env ?? process.env;
  const keys = env.WOLFPACK_LOCAL_KEYS_FILE?.trim();
  const file = env.WOLFPACK_KEY_USES_FILE?.trim() || (keys ? keyUsesFileFor(keys) : undefined);
  if (!file) return undefined;
  const own = opts.tierProviders?.[tier];
  const used = providersInUse(opts.tierProviders);
  const candidates = own ? [own] : used.length ? used : PROVIDERS.filter((p) => (p.capabilities as readonly string[]).includes("chat")).map((p) => p.id);
  const uses = readKeyUses(file);
  const off = candidates.find((p) => !isUseOn(uses, p, "chat"));
  return off ? offMessage(off, "chat") : undefined;
}
