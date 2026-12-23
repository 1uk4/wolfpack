/**
 * Typed adapter failures. The sweep's classifyError (kb/librarian/backoff.ts)
 * reads `errorClass` / `parkNow` so it never has to guess from message text.
 */

// wolfd's bundles each carry their own copy of this module, and a plug-in's errors come through the shared kit: instanceof must hold
// across copies, so each class answers by a Symbol.for brand rather than by prototype identity.
const INFRA = Symbol.for("wolfpack.engine.LlmInfraError");
const TRUNCATED = Symbol.for("wolfpack.engine.OutputTruncatedError");
// `instanceof` checks a Symbol.for brand, so an error from another bundle copy of the engine (or a plug-in's ctx.kit) still matches.
// A subclass inherits the static check and would match every base instance: give a subclass its own `static [Symbol.hasInstance]`.
const branded = (v: unknown, brand: symbol): boolean => typeof v === "object" && v !== null && (v as Record<symbol, unknown>)[brand] === true;

/** The LLM transport is unavailable (limit hit, auth, spawn, network): back off, don't count against the item. */
export class LlmInfraError extends Error {
  readonly errorClass = "infra" as const;
  readonly [INFRA] = true;
  static [Symbol.hasInstance](v: unknown): boolean {
    return branded(v, INFRA);
  }
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "LlmInfraError";
  }
}

/** The model hit its output cap. The same prompt gives the same result, so it is not retried. */
export class OutputTruncatedError extends Error {
  readonly errorClass = "item" as const;
  /** Park the item now — retrying cannot help. */
  readonly parkNow = true as const;
  readonly [TRUNCATED] = true;
  static [Symbol.hasInstance](v: unknown): boolean {
    return branded(v, TRUNCATED);
  }
  readonly parkReason = "output too long";
  constructor(
    readonly model: string,
    readonly maxTokens: number,
    readonly outputLength: number,
  ) {
    super(`output too long: ${model} hit max_tokens (${maxTokens}) after ${outputLength} chars`);
    this.name = "OutputTruncatedError";
  }
}
