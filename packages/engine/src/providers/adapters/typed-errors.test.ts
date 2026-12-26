import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { AnthropicAdapter } from "./anthropic.js";
import { OutputTruncatedError } from "./errors.js";

const schema = z.object({ ok: z.boolean() });
const base = { system: "s", prompt: "p", model: "claude-x", maxTokens: 16000 };

describe("anthropic adapter truncation", () => {
  it("throws OutputTruncatedError on stop_reason max_tokens", async () => {
    const events = [
      [
        "message_start",
        {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            model: "m",
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        },
      ],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: '{"ok": tr' } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "max_tokens", stop_sequence: null }, usage: { output_tokens: 16000 } }],
      ["message_stop", { type: "message_stop" }],
    ];
    const body = events.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join("");
    const fetch = vi.fn(async () => new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const adapter = new AnthropicAdapter({ apiKey: "k", fetch: fetch as any });
    const err = await adapter.extract(schema, base).catch((e) => e);
    expect(err).toBeInstanceOf(OutputTruncatedError);
    expect(err).toMatchObject({ maxTokens: 16000, outputLength: 9 });
    expect(fetch).toHaveBeenCalledTimes(1); // not retried
  });
});
