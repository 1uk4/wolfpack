import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { describe, expect, it } from "vitest";
import { requestMarkExtension } from "./request-mark.js";

describe("the model request mark", () => {
  it("lets the model call go on when the conversation cannot be read", async () => {
    const heard = () => {};
    subscribe("wolfpack:wolf.model", heard);
    const before = requestMarkExtension.hooks![0]!.handlers as { beforeRequest: (...args: unknown[]) => Promise<unknown> };
    const api = { conversationId: 1, snapshot: () => Promise.reject(new Error("store closed")) };
    await expect(before.beforeRequest({ messages: [] }, api, {}).finally(() => unsubscribe("wolfpack:wolf.model", heard))).resolves.toBeUndefined();
  });
});
