import { describe, expect, it, vi } from "vitest";
import { createFocusStore } from "../adapters/focus-store.js";
import { ThreadRuntime } from "./thread.js";
import { chatBlockFor } from "./chat-block.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OFF = "Chat is off for the Anthropic key. Turn it on in Settings → Connections.";

function rig(block: string | undefined) {
  const conv = { id: "1", submit: vi.fn(async () => ({ messageId: "9", disposition: "started" })) };
  const emitted: unknown[] = [];
  const host = {
    name: "w",
    den: undefined,
    focus: createFocusStore(undefined),
    settleMs: 1,
    closing: () => false,
    emitWolf() {},
    onError() {},
    chatBlock: () => block,
  } as never;
  const rt = new ThreadRuntime({ id: "w/home" } as never, conv as never, host);
  rt.observe((ev) => void emitted.push(ev));
  return { rt, conv, emitted };
}

describe("chat-off gate at the one model-turn choke point", () => {
  it("refuses an agent, system and resubmitted turn with an error event and no model call", async () => {
    for (const opts of [{ origin: "agent" }, { origin: "system", internal: true }, { origin: "owner", resubmit: true }] as const) {
      const { rt, conv, emitted } = rig(OFF);
      await expect(rt.submit("hi", "followUp", [], opts)).rejects.toMatchObject({ code: "use_off" });
      expect(conv.submit).not.toHaveBeenCalled();
      expect(emitted).toMatchObject([{ type: "error", message: OFF }]);
    }
  });

  it("runs the turn when chat is on", async () => {
    const { rt, conv } = rig(undefined);
    await rt.submit("hi", "followUp", [], { origin: "agent" });
    expect(conv.submit).toHaveBeenCalledTimes(1);
  });
});

describe("chatBlockFor", () => {
  const usesFile = (uses: object) => {
    const f = join(mkdtempSync(join(tmpdir(), "chatblock-")), "uses.json");
    writeFileSync(f, JSON.stringify(uses));
    return f;
  };
  it("checks the providers in use when the tier has no provider of its own", () => {
    const env = { WOLFPACK_KEY_USES_FILE: usesFile({ anthropic: { chat: false } }) };
    expect(chatBlockFor({ env, tierProviders: { main: "anthropic" } }, "fast")).toBe(OFF);
  });
  it("falls back to every chat provider when no tier map exists", () => {
    const env = { WOLFPACK_KEY_USES_FILE: usesFile({ anthropic: { chat: false } }) };
    expect(chatBlockFor({ env }, "main")).toBe(OFF);
  });
  it("lets chat run when it is on", () => {
    const env = { WOLFPACK_KEY_USES_FILE: usesFile({ anthropic: { chat: true } }) };
    expect(chatBlockFor({ env, tierProviders: { main: "anthropic" } }, "main")).toBeUndefined();
  });
});
