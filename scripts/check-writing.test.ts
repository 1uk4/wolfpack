import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs
import { checkMarkdown } from "./check-writing.mjs";

const found = (text: string) => checkMarkdown(text).map((f: { line: number; rule: string }) => `${f.line} ${f.rule}`);
const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");

describe("check-writing sentences", () => {
  it("reports a sentence over 25 words on the line where it starts", () => {
    expect(found(`A short one. ${words(25)}.\n\nFine. Also\nfine. A ${words(12)}\n${words(13)}.\n`)).toEqual(["4 long-sentence"]);
  });
  it("does not split at abbreviations, file names, versions or decimals", () => {
    const text = `${words(12)}, e.g. The app.config.json file of 2.5 MB in v1.4.0 vs. Node etc. and ${words(12)}.`;
    expect(found(text)).toEqual(["1 long-sentence"]);
  });
  it("splits before a name that starts in lower case", () => {
    expect(found(`${words(20)}. pnpm ${words(20)}.`)).toEqual([]);
  });
  it("counts each list item and each label line on its own", () => {
    expect(found(`- ${words(20)}\n- ${words(20)}\n1. ${words(20)}\n\nStatus: ${words(20)}\nOwner: ${words(20)}\n`)).toEqual([]);
  });
});

describe("check-writing exemptions", () => {
  it.each([
    ["front matter", "---\ndescription: a — b\n---\n"],
    ["fenced code", "```sh\nin order to — x\n\nin order to\n```\n"],
    ["a fence inside a longer fence", "````md\n```\n— x\n```\n— y\n````\n"],
    ["indented code", "Run:\n\n    a — b\n"],
    ["inline code", "Type `a — b` and `in\norder to`.\n"],
    ["quoted text", 'Wrong: "in order to — x" and “serves as”.\n'],
    ["block quotes", "> a — b\n"],
    ["link targets and bare URLs", "See [the page](https://x.test/in-order-to—a) at https://x.test/—b now.\n"],
    ["table rows", "| a — b |\n|---|\n\na — b | c\n--|--\nd — e | f\n"],
    ["headings and comments", "# A — B\n\n<!-- a — b -->\n"],
  ])("skips %s", (_name, text) => {
    expect(found(text)).toEqual([]);
  });
  it("still reports prose and link text after skipped parts, on the right line", () => {
    expect(found("---\nt: x\n---\n```\ncode\n```\nUse `a\nb` here — now.\n\n- [It serves as](x.md) a base.\n")).toEqual(["8 em-dash", "10 filler-phrase"]);
  });
  it("reads a line that opens with an inline triple-backtick span as prose, not as a fence", () => {
    expect(found("```a``` is inline.\n\nHere — now.\n")).toEqual(["3 em-dash"]);
  });
  it("keeps the sentence end of a quote or code span", () => {
    expect(found(`${words(20)} "done." ${words(20)}.`)).toEqual([]);
  });
});
