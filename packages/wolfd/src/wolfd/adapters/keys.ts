/** The `@wolfpack/client`-backed KeysPort; `keys()` is the module-level seam, as `hub()` is. */
import { CAPABILITIES, PROVIDERS, KeyChecker, isUseOn, normalizeKey, offMessage, providerForSlot, usesOf } from "@wolfpack/client/runtime";
import { keyUsesFileFor, readKeyUses, writeKeyUses } from "@wolfpack/client/node";
import type { KeysPort } from "../ports/keys.js";

const keysAdapter: KeysPort = {
  CAPABILITIES,
  PROVIDERS,
  KeyChecker,
  normalizeKey,
  providerForSlot,
  usesOf,
  isUseOn,
  offMessage,
  keyUsesFileFor,
  readKeyUses,
  writeKeyUses,
};

export function keys(): KeysPort {
  return keysAdapter;
}
