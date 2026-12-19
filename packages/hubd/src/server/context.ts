import type { IncomingMessage } from "node:http";
import type { TokenStore } from "../auth.js";
import type { AuthLimits } from "./auth-limits.js";
import type { Gates } from "./gates.js";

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
}
