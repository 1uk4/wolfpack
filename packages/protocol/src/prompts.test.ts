import { describe, expect, it } from "vitest";
import { PromptViewSchema } from "./prompts.js";

const base = { id: "x", group: "g", label: "l", editable: false, text: "t", source: "default", etag: "e" };

describe("PromptViewSchema kind", () => {
  it("accepts every kind the wolfd catalog emits", () => {
    for (const kind of ["editable", "system-block", "tool", "pipeline", "compaction", "request-section", "delivery"]) {
      expect(PromptViewSchema.parse({ ...base, kind }).kind).toBe(kind);
    }
  });
  it("maps an unknown future kind to other instead of failing the list", () => {
    expect(PromptViewSchema.parse({ ...base, kind: "agent-profile" }).kind).toBe("other");
  });
});
