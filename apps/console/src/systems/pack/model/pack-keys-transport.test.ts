import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keyMachineOf, cellOf, cellText } from "./keys.ts";

const m = { id: "mac", link: "online", roles: [] as string[] };
const answer = { keys: [], machineKey: { publicKey: "pk", fingerprint: "fp", changed: false } };
const presence = (entries: { kind: string; id: string; transport?: "api" | "subscription" }[], hubMemory?: "subscription" | "api" | "none") => ({
  machines: [{ id: "mac", machine: "mac", entries }],
  hub: { machine: "mac", entry: hubMemory ? { memoryTransport: hubMemory } : {} },
});
const chat = (p: ReturnType<typeof presence>) => cellText(cellOf(keyMachineOf(m, answer, p), "anthropic", true, "chat"));
const memory = (p: ReturnType<typeof presence>) => cellText(cellOf(keyMachineOf(m, answer, p), "anthropic", true, "memory"));

describe("Keys grid joins wolf transports from presence", () => {
  it("shows Claude subscription when every wolf is on the subscription", () => {
    const p = presence(
      [
        { kind: "wolfd", id: "a", transport: "subscription" },
        { kind: "wolfd", id: "b", transport: "subscription" },
      ],
      "subscription",
    );
    assert.equal(chat(p), "Claude subscription");
    assert.equal(memory(p), "Claude subscription");
  });
  it("asks for a key when a wolf uses the API and none is set", () => {
    assert.equal(chat(presence([{ kind: "wolfd", id: "a", transport: "api" }])), "Needs a key");
  });
  it("asks for a key when wolves are mixed", () => {
    assert.equal(
      chat(
        presence([
          { kind: "wolfd", id: "a", transport: "api" },
          { kind: "wolfd", id: "b", transport: "subscription" },
        ]),
      ),
      "Needs a key",
    );
  });
  it("asks for a key on a machine with no wolves, and when a wolf did not report", () => {
    assert.equal(chat(presence([])), "Needs a key");
    assert.equal(
      chat(
        presence([
          { kind: "wolfd", id: "a", transport: "subscription" },
          { kind: "wolfd", id: "b" },
        ]),
      ),
      "Needs a key",
    );
  });
  it("memory needs a key when the hub has none, even if all wolves are on the subscription", () => {
    assert.equal(memory(presence([{ kind: "wolfd", id: "a", transport: "subscription" }], "none")), "Needs a key");
  });
});
