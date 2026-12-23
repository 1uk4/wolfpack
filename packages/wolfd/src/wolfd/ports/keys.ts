/**
 * Provider keys and their "Use for" ticks as wolfd services see them (work-wolfpack-HCuz3CM). Services import this interface only;
 * `adapters/keys.ts` builds it on `@wolfpack/client`. The type imports are the SDK's own contract types (no runtime import).
 */
export type { FetchLike, Uses, UsesByProvider } from "@wolfpack/client/runtime";

export interface KeysPort
  extends
    Pick<
      typeof import("@wolfpack/client/runtime"),
      "CAPABILITIES" | "PROVIDERS" | "KeyChecker" | "normalizeKey" | "providerForSlot" | "usesOf" | "isUseOn" | "offMessage"
    >,
    Pick<typeof import("@wolfpack/client/node"), "keyUsesFileFor" | "readKeyUses" | "writeKeyUses"> {}
