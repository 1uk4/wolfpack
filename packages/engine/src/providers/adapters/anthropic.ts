/**
 * Anthropic adapter — uses the Anthropic SDK to make structured extraction calls.
 *
 * Strategy:
 *   1. Send prompt with instructions to return JSON matching the schema
 *   2. Parse the JSON from the response
 *   3. Validate against the Zod schema
 *   4. On validation failure, retry with the error message for self-correction
 *   5. Track token usage on every call
 */
import Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import type {
  KnowledgeAdapter,
  ExtractOptions,
  UsageRecord,
} from "./adapter.js";
import { buildSystemWithSchema, extractJSON } from "./json-extract.js";
import { effortFor } from "../../models/tiers.js";
import { OutputTruncatedError } from "./errors.js";
import { DEFAULT_MAX_TOKENS } from "../../config/engine-config.js";

export interface AnthropicAdapterOptions {
  /** Omit to fall back to the SDK's ANTHROPIC_API_KEY env lookup. */
  apiKey?: string;
  baseUrl?: string;
  /** Per-request timeout in ms. Bounds a single hanging call. */
  timeoutMs?: number;
  /** Custom fetch (tests). */
  fetch?: typeof fetch;
}

export class AnthropicAdapter implements KnowledgeAdapter {
  private client: Anthropic;

  constructor(options: AnthropicAdapterOptions) {
    this.client = new Anthropic({
      ...(options.apiKey ? { apiKey: options.apiKey } : {}),
      ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
      ...(options.timeoutMs ? { timeout: options.timeoutMs } : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async extract<T>(
    schema: z.ZodType<T>,
    options: ExtractOptions
  ): Promise<{ data: T; usage: UsageRecord }> {
    const maxRetries = options.maxRetries ?? 2;
    let lastError: Error | null = null;
    let totalInput = 0;
    let totalOutput = 0;
    let totalCacheRead = 0;
    let totalCacheWrite = 0;

    // Build the system prompt with schema instructions
    const systemWithSchema = buildSystemWithSchema(options.system, schema);

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      options.signal?.throwIfAborted();
      const messages: Anthropic.MessageParam[] = [];

      if (attempt === 0) {
        messages.push({ role: "user", content: options.prompt });
      } else {
        // Self-correction: include the previous attempt and error
        messages.push({ role: "user", content: options.prompt });
        messages.push({
          role: "assistant",
          content: lastError?.message ?? "Invalid output",
        });
        messages.push({
          role: "user",
          content: [
            "Your previous response did not match the required schema.",
            "Validation error:",
            lastError?.message ?? "Unknown error",
            "",
            "Please try again. Respond with valid JSON only.",
          ].join("\n"),
        });
      }

      // Streamed: a long reply (e.g. a large merge) arrives as it is written
      // instead of one silent request, and aborting the signal stops it.
      const response = await this.client.messages
        .stream(
          {
            model: options.model,
            max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
            ...thinkingParams(options),
            system: systemWithSchema,
            messages,
          },
          options.signal ? { signal: options.signal } : undefined
        )
        .finalMessage();

      // Track usage
      totalInput += response.usage.input_tokens;
      totalOutput += response.usage.output_tokens;
      totalCacheRead += response.usage.cache_read_input_tokens ?? 0;
      totalCacheWrite += response.usage.cache_creation_input_tokens ?? 0;

      // Extract text content
      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map((block) => block.text)
        .join("");

      // A reply cut off at the cap can't be valid JSON, and re-asking gives the same cut.
      if (response.stop_reason === "max_tokens") {
        throw new OutputTruncatedError(options.model, options.maxTokens ?? DEFAULT_MAX_TOKENS, text.length);
      }

      // Parse JSON from response
      const json = extractJSON(text);
      if (json === null) {
        // Dump full response to help diagnose malformed/truncated output.
        // stop_reason tells us if the model ran into max_tokens (truncation).
        const stop = (response as any).stop_reason ?? "?";
        const tail = text.length > 400 ? text.slice(-200) : "";
        if (process.env.WOLFPACK_LLM_DEBUG) {
          console.error(
            `[anthropic] JSON extract FAILED (stop=${stop}, len=${text.length}):\n` +
              `--- HEAD ---\n${text.slice(0, 400)}\n--- TAIL ---\n${tail}\n---`
          );
        }
        lastError = new Error(
          `Could not extract JSON from response (stop=${stop}, len=${text.length}): ${text.slice(0, 160)} ... ${tail}`
        );
        continue;
      }

      // Validate against schema
      const result = schema.safeParse(json);
      if (result.success) {
        return {
          data: result.data,
          usage: {
            step: "",  // Filled in by the caller
            model: options.model,
            inputTokens: totalInput,
            outputTokens: totalOutput,
            cacheReadTokens: totalCacheRead,
            cacheWriteTokens: totalCacheWrite,
            timestamp: new Date().toISOString(),
          },
        };
      }

      // Validation failed — build error message for retry
      lastError = new Error(
        result.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ")
      );
    }

    throw new Error(
      `Failed to extract valid output after ${maxRetries + 1} attempts. ` +
        `Last error: ${lastError?.message}`
    );
  }
}

/**
 * Thinking → request params. Temperature is sent only when a caller sets it:
 * Claude 5 models reject `temperature` outright ("deprecated for this
 * model"), so the default request carries none. `off` disables thinking
 * explicitly; any other level turns on adaptive thinking at that effort and
 * never sends temperature (the API only accepts the default while thinking).
 */
export function thinkingParams(options: Pick<ExtractOptions, "thinking" | "temperature">): {
  temperature?: number;
  thinking?: Anthropic.ThinkingConfigParam;
  output_config?: Anthropic.OutputConfig;
} {
  const level = options.thinking;
  const temperature = options.temperature === undefined ? {} : { temperature: options.temperature };
  if (!level) return temperature;
  if (level === "off") return { ...temperature, thinking: { type: "disabled" } };
  return { thinking: { type: "adaptive" }, output_config: { effort: effortFor(level) } };
}
