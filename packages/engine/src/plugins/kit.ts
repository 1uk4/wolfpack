/**
 * The toolkit a provider plug-in is handed as `ctx.kit` (work-wolfpack-ZXnXqvp). A plug-in is installed standalone and may not import
 * @wolfpack/*, yet some behaviour only works when wolfpack recognises it: the error classes the sweep and memory steps test with
 * `instanceof`, and the stream wrappers that share per-round state with each other. Generic names, no provider named.
 */
import { LlmInfraError, OutputTruncatedError } from "../providers/adapters/errors.js";
import { guardProviderStreams } from "../providers/guard.js";
import { CONTINUE_PROMPT, withDroppedCallNet } from "../providers/dropped-call.js";
import { withMaxTurnsAsTurnEnd } from "../providers/max-turns.js";

/**
 * Standalone shape of the kit: a plug-in without @wolfpack imports can copy this block as is (documented in providers/README.md).
 * The kit's real functions are structurally assignable to it.
 */
export interface PluginKit {
  /** Throw these from an engine adapter: infra = the transport is down (back off, not the item's fault); truncated = output cap hit (parked, not retried). */
  errors: {
    LlmInfraError: new (message: string, options?: { cause?: unknown }) => Error & { readonly errorClass: "infra" };
    OutputTruncatedError: new (model: string, maxTokens: number, outputLength: number) => Error & { readonly errorClass: "item"; readonly parkNow: true };
  };
  /** Makes a synchronous throw out of stream()/streamSimple() an `error` stream event. Mutates and returns the provider. */
  guardStreams<T extends object>(provider: T): T;
  /** Wraps a pi stream function: retries once a round whose tool call was dropped or whose reply was an empty acknowledgement. Pairs with `rewriteTurnLimit`. */
  withRoundRetry: (...args: any[]) => any;
  /** Wraps a `query` function with a `maxTurns` option: a max-turns result after a tool call becomes a normal turn end and is recorded for `withRoundRetry`. */
  rewriteTurnLimit: (...args: any[]) => any;
  /** The prompt to send after each tool-result round. */
  continuePrompt: string;
}

// One kit per process: wolfd's bundles each carry a copy of this module, so it lives on globalThis like the registries.
const KIT_KEY = Symbol.for("wolfpack.engine.pluginKit");
export const pluginKit: PluginKit = ((globalThis as any)[KIT_KEY] ??= Object.freeze({
  errors: Object.freeze({ LlmInfraError, OutputTruncatedError }),
  guardStreams: guardProviderStreams,
  withRoundRetry: withDroppedCallNet,
  rewriteTurnLimit: withMaxTurnsAsTurnEnd,
  continuePrompt: CONTINUE_PROMPT,
})) as PluginKit;
