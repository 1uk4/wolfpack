import type { IncomingMessage, ServerResponse } from "node:http";
import type { EventActor } from "@wolfpack/protocol";
import type { AsyncLocalStorage } from "node:async_hooks";
import type { createWorkspaceRoutes } from "../workspace-routes.js";
import type { ActivityBus } from "../activity/bus.js";
import type { TokenStore } from "../auth.js";
import type { AuthLimits } from "./auth-limits.js";
import type { Gates } from "./gates.js";
import type { AuthIdentity } from "../auth.js";
import type { createEventBus } from "../events.js";
import type { HubHealth } from "../health.js";
import type { Link } from "../link.js";
import type { CommandHub } from "../commands.js";
import type { MachineKeys } from "../machine-keys.js";
import type { createPackRoutes } from "../pack-routes.js";
import type { Presence } from "../presence.js";
import type { createRegistry } from "../registry.js";

/**
 * What a route handler can reach. It starts minimal and grows as handlers move out of `createHubServer`'s closure.
 * A closure value that handlers change (e.g. `workRevision`) goes in through a box or a method here, never as a copied value.
 */
export interface HubCtx {
  readonly dataDir: string;
  readonly tokens: TokenStore;
  readonly gates: Gates;
  /** Pair-failure and device-mutation limiters; `stop()` ends the sweeper (called from close). */
  readonly authLimits: AuthLimits;
  /** The normalised console URL for the pair page, when configured. */
  readonly consoleUrl: string | undefined;
  readonly readBody: (req: IncomingMessage) => Promise<unknown>;
  /** The hub clock (`opts.now`), read per call. */
  readonly now: () => number;
  /** The pack/machine/wolf route service (a reference). */
  readonly packRoutes: ReturnType<typeof createPackRoutes>;
  /** Tells revoke listeners a token id is gone (a reference). */
  readonly fireRevoked: (id: string) => void;
  /** The KB domains an identity may read; undefined = all (a reference). */
  readonly readableDomains: (id: AuthIdentity) => Set<string> | undefined;
  readonly presenceStore: Presence;
  readonly machineKeys: MachineKeys;
  readonly bus: ReturnType<typeof createEventBus>;
  /** The guarded activity bus (a reference). */
  readonly activityBus: ActivityBus;
  /** Maps a caller to its pack (a reference). */
  readonly packOf: (identity: AuthIdentity) => string;
  /** Open SSE responses per token id, so a revoke can close them (a shared mutable Map, by reference). */
  readonly streams: Map<string, Set<ServerResponse>>;
  /** The workspace CRUD service (a reference). */
  readonly workspaceRoutes: ReturnType<typeof createWorkspaceRoutes>;
  /** The per-request writer-actor holder (an AsyncLocalStorage, by reference; `getStore()` is read per request). */
  readonly writerActor: AsyncLocalStorage<{ actor?: EventActor }>;
  readonly bodyTimeoutMs: number | undefined;
  /** Getters: assigned during startup, read per request. */
  readonly health: HubHealth | undefined;
  readonly registry: ReturnType<typeof createRegistry>;
  readonly link: Link;
  readonly commandHub: CommandHub;
}
