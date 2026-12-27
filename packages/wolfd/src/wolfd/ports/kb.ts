/**
 * The hub-backed KB as wolfd services see it. Services import this interface only; `adapters/kb.ts` builds it on `@wolfpack/kb-curate/hub-kb`.
 * Only the methods wolfd uses. Types only.
 */
interface HubKbSettings {
  hubUrl: string;
  token: string;
  mirrorDir: string;
  kbOps: string;
}
interface WolfIdentity {
  file: string;
  identity: { name: string; domains: string[] };
}
export interface RunningHubKb {
  feedNow(): Promise<{ sent: number; failed: number; rejected: number; deferred: number }>;
  stop(): void;
}

export interface KbPort
  extends
    Pick<typeof import("@wolfpack/kb-core"), "roleOfWorkKind" | "isCompleteStage" | "promptSection">,
    Pick<typeof import("@wolfpack/kb-store/shared"), "ledgerFile" | "vectorsDir" | "workLedgerFile">,
    Pick<typeof import("@wolfpack/kb-curate/librarian"), "kbLockFile">,
    Pick<typeof import("@wolfpack/kb-read"), "parseKbSearchHits" | "isSafeKbId" | "normalizeKbId" | "KbMirror" | "formatKbSearchLines">,
    Pick<typeof import("@wolfpack/kb-read/graph"), "UnknownDomainError" | "buildKbGraph" | "listDomainDirs" | "readKbEntry"> {
  /** The hub KB settings in `env` (WOLFPACK_HUB_KB=1 and friends), or undefined when not enabled. Throws on a half-set config. */
  hubKbFromEnv(config: WolfIdentity, env: NodeJS.ProcessEnv): HubKbSettings | undefined;
  /** Mirror the wolf's domains from the hub and feed its inbox lane to `/v1/contributions`. */
  startHubKb(settings: HubKbSettings, config: WolfIdentity, env: NodeJS.ProcessEnv, log: (l: string) => void): RunningHubKb;
}
