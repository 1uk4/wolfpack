import { describe, expect, it } from "vitest";
import { messagesFromEntries } from "./messages.js";

type Entries = Parameters<typeof messagesFromEntries>[0];
let n = 0;
const entry = (kind: string, text: string, message: object = {}) =>
  ({ id: ++n, kind, model: [{ content: text ? [{ type: "text", text }] : [], timestamp: n, ...message }] }) as unknown as Entries[number];
const user = (text: string) => entry("pi.user", text);
const said = (text: string, stopReason = "stop", provider = "anthropic") => entry("pi.assistant", text, { stopReason, provider });
const texts = (...entries: Entries[number][]) => messagesFromEntries(entries).map((m) => m.text);

describe("text a restart cut off", () => {
  it("is left out once the model writes the reply again", () => {
    expect(texts(user("GO"), said("partial ", "aborted"), said("DONE"))).toEqual(["GO", "DONE"]);
    expect(texts(user("GO"), said("before"), said("partial ", "aborted"), said("", "error"), said("DONE"))).toEqual(["GO", "before\n\nDONE"]);
  });

  it("stays when the owner cut it off with Stop or a message", () => {
    expect(texts(user("GO"), said("partial ", "aborted"))).toEqual(["GO", "partial "]);
    expect(texts(user("GO"), said("partial ", "aborted"), user("NEXT"), said("DONE"))).toEqual(["GO", "partial ", "NEXT", "DONE"]);
    expect(texts(user("GO"), said("partial ", "aborted"), said("stopped", "stop", "wolfpack"))).toEqual(["GO", "partial \n\nstopped"]);
  });
});
