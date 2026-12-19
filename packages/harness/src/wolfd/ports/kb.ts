/**
 * The hub-backed KB as wolfd services see it. Services import this interface only; `adapters/kb.ts` builds it on `@wolfpack/kb-curate/hub-kb`.
 * Only the methods wolfd uses. Types only.
 */
export interface HubKbSettings { hubUrl: string; token: string; mirrorDir: string; kbOps: string }
export interface WolfIdentity { file: string; identity: { name: string; domains: string[] } }
export interface RunningHubKb { feedNow(): Promise<{ sent: number; failed: number; rejected: number; deferred: number }>; stop(): void }

export interface KbPort {
  /** The hub KB settings in `env` (WOLFPACK_HUB_KB=1 and friends), or undefined when not enabled. Throws on a half-set config. */
  hubKbFromEnv(config: WolfIdentity, env: NodeJS.ProcessEnv): HubKbSettings | undefined;
  /** Mirror the wolf's domains from the hub and feed its inbox lane to `/v1/contributions`. */
  startHubKb(settings: HubKbSettings, config: WolfIdentity, env: NodeJS.ProcessEnv, log: (l: string) => void): RunningHubKb;
}
