/**
 * The toolkit a provider plug-in is handed as `ctx.kit` (work-wolfpack-ZXnXqvp). A plug-in is installed standalone and may not import
 * @wolfpack/*, yet some behaviour only works when wolfpack recognises it: the error classes the sweep and memory steps test with
 * `instanceof`, and the stream wrappers that share per-round state with each other. Generic names, no provider named.
 */
import { LlmInfraError, OutputTruncatedError } from "../providers/adapters/errors.js";
import { guardProviderStreams } from "../providers/guard.js";
import { CONTINUE_PROMPT, withDroppedCallNet } from "../providers/dropped-call.js";
import { withMaxTurnsAsTurnEnd } from "../providers/max-turns.js";

export interface PluginKit {
  /** Throw these from an engine adapter: infra = the transport is down (back off, not the item's fault); truncated = output cap hit (parked, not retried). */
  errors: { LlmInfraError: typeof LlmInfraError; OutputTruncatedError: typeof OutputTruncatedError };
  /** Makes a synchronous throw out of stream()/streamSimple() an `error` stream event. Mutates and returns the provider. */
  guardStreams: typeof guardProviderStreams;
  /** Wraps a pi stream function: retries once a round whose tool call was dropped or whose reply was an empty acknowledgement. Pairs with `rewriteTurnLimit`. */
  withRoundRetry: typeof withDroppedCallNet;
  /** Wraps an Agent-SDK-style `query` (maxTurns: 1): a max-turns result after a tool call becomes a normal turn end and is recorded for `withRoundRetry`. */
  rewriteTurnLimit: typeof withMaxTurnsAsTurnEnd;
  /** The prompt to send after each tool-result round. */
  continuePrompt: string;
}

export const pluginKit: PluginKit = {
  errors: { LlmInfraError, OutputTruncatedError },
  guardStreams: guardProviderStreams,
  withRoundRetry: withDroppedCallNet,
  rewriteTurnLimit: withMaxTurnsAsTurnEnd,
  continuePrompt: CONTINUE_PROMPT,
};
