import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createEngine } from "./engine.js";
import { AnthropicAdapter } from "../providers/adapters/anthropic.js";
import { registerAdapter } from "../providers/adapters/index.js";

const schema = z.object({ ok: z.boolean() });

/** A fake Anthropic stream that answers every request with prose, never JSON. */
const proseStream = () => {
  const events: [string, unknown][] = [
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
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "not json" } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } }],
    ["message_stop", { type: "message_stop" }],
  ];
  const body = events.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
};

describe("engine.call retries", () => {
  it("sends the prompt once when the caller sets maxRetries 0 (a large consolidate prompt must not go out twice)", async () => {
    const fetch = vi.fn(async () => proseStream());
    registerAdapter("fake-retries", () => new AnthropicAdapter({ apiKey: "k", fetch: fetch as any }));
    const engine = createEngine({ provider: "fake-retries", defaultModel: "m", usageLog: false } as never);
    await expect(engine.call("consolidate", schema, { system: "s", prompt: "BIG PROMPT", maxRetries: 0 })).rejects.toThrow(/1 attempts/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
