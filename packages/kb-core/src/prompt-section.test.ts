import { describe, expect, it } from "vitest";
import { promptSection } from "./work.js";

describe("promptSection", () => {
  it("returns the text under ## Prompt up to the next H1/H2, and ignores a ## Prompt line inside a code fence", () => {
    expect(promptSection("# T\n\n## Prompt\n\nDo it.\n\n### Sub\nmore\n\n## Plan\nx\n")).toBe("Do it.\n\n### Sub\nmore");
    expect(promptSection("# T\n\n```md\n## Prompt\nfake\n```\n\n## Plan\nx\n")).toBe("");
    expect(promptSection("## Prompt\nreal\n```\n## Plan\nnot a heading\n```\nend\n## Plan\nx")).toBe("real\n```\n## Plan\nnot a heading\n```\nend");
  });
});
