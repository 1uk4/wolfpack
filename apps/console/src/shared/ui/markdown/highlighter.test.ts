import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createHighlighter, type BundledLanguage, type Highlighter } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { createCodeHighlighter, newGrowing, type Growing } from "./highlighter.ts";

const THEMES = ["github-light", "github-dark"] as const;

const full = async (language: BundledLanguage, code: string) => {
  const highlighter = await createHighlighter({ themes: [...THEMES], langs: [language], engine: createJavaScriptRegexEngine({ forgiving: true }) });
  return highlighter.codeToTokens(code, { lang: language, themes: { light: THEMES[0], dark: THEMES[1] } }).tokens;
};

const text = (result: { tokens: { content: string }[][] } | null) => result!.tokens.map((line) => line.map((t) => t.content).join("")).join("\n");

function counted(fail: (code: string) => boolean = () => false) {
  const sent: string[] = [];
  const loading: Promise<unknown>[] = [];
  const highlighter = createCodeHighlighter((options) => {
    const loaded = createHighlighter(options).then((real) => {
      const tokenise: Highlighter["codeToTokens"] = (code, opts) => {
        sent.push(code);
        if (fail(code)) throw new Error("tokeniser failed");
        return real.codeToTokens(code, opts);
      };
      return { ...real, codeToTokens: tokenise };
    });
    loading.push(loaded);
    return loaded;
  });
  const show = (growing: Growing | undefined, language: string, code: string, callback?: Parameters<typeof highlighter.highlight>[1]) =>
    highlighter.highlight({ code, language: language as BundledLanguage, themes: [...THEMES] }, callback, growing);
  const ready = async (language: string) => {
    show(newGrowing(), language, "");
    await Promise.all(loading);
    sent.length = 0;
  };
  return { highlighter, show, sent, ready, loaded: () => Promise.all(loading) };
}

const samples: [BundledLanguage, string][] = [
  ["typescript", 'const a = `one\n  two ${a + `in\nner`}\n`;\n/* block\n\n   comment */\nfunction f(x: number) {\n  return /re[/]x/g.test("s");\n}\n'],
  ["markdown", "# Title\n\n```ts\nconst inner = 1;\n```\n\n> quote\n> more\n\n<!-- open\nclose -->\n"],
  ["html", '<div class="x">\n<script>\nconst s = "a";\n/* c\n*/\n</script>\n<style>\n.a { color: red }\n</style>\n</div>\n'],
  ["python", 'def f():\n    """doc\n    string"""\n    return f"{1 +\n2}"\n'],
  ["shellscript", "cat <<EOF\nhello $USER\nEOF\necho 'a\nb'\n"],
  ["yaml", "a: |\n  block\n  text\n\nb: [1,\n  2]\n"],
];

describe("incremental colouring", () => {
  for (const [language, sample] of samples) {
    for (const eol of ["\n", "\r\n"]) {
      it(`gives ${language} the tokens of a full highlight at every cut (${eol === "\n" ? "LF" : "CRLF"})`, async () => {
        const { show, ready } = counted();
        await ready(language);
        const code = sample.replaceAll("\n", eol);
        const growing = newGrowing();
        for (let cut = 1, step = 1; cut <= code.length; cut += step = (step % 7) + 1) {
          const text = code.slice(0, cut);
          assert.deepEqual(show(growing, language, text)?.tokens, await full(language, text), JSON.stringify(text));
        }
        assert.deepEqual(show(growing, language, code)?.tokens, await full(language, code));
      });
    }
  }

  it("does no more work for a delta at the end of a long block than of a short one", async () => {
    const { show, sent, ready } = counted();
    await ready("typescript");
    const growing = newGrowing();
    const line = "const value = 1;";
    show(growing, "typescript", `${line}\n`.repeat(500) + "co");
    sent.length = 0;
    show(growing, "typescript", `${line}\n`.repeat(500) + "cons");
    show(growing, "typescript", `${line}\n`.repeat(500) + `${line}\nlet`);
    assert.deepEqual(sent, ["cons", line, "let"]);
    sent.length = 0;
    show(growing, "typescript", `${line}\n`.repeat(500) + `${line}\nlet`);
    assert.deepEqual(sent, []);
  });

  it("starts over when text that was already coloured changes", async () => {
    const { show, ready } = counted();
    await ready("typescript");
    const growing = newGrowing();
    show(growing, "typescript", "const a = 1;\nconst b = 2;\nco");
    const rewritten = "/* a = 1;\nconst b = 2;\nco";
    assert.deepEqual(show(growing, "typescript", rewritten)?.tokens, await full("typescript", rewritten));
  });

  it("is plain but complete while the language loads, then wakes only the latest caller, with one pass", async () => {
    const { show, sent, loaded } = counted();
    const growing = newGrowing();
    const woken: string[] = [];
    let result;
    for (const code of ["const a", "const a = 1;\ncon"]) {
      const first = show(growing, "typescript", code, (r) => (woken.push(code), (result = r)));
      assert.equal(first?.tokens.map((l) => l.map((t) => t.content).join("")).join("\n"), code);
    }
    await loaded();
    assert.deepEqual(woken, ["const a = 1;\ncon"]);
    assert.deepEqual((result as unknown as { tokens: unknown }).tokens, await full("typescript", "const a = 1;\ncon"));
    assert.deepEqual(sent, ["const a = 1;", "con"]);
  });

  it("reuses the tokens when a block closes with the text already coloured", async () => {
    const { show, sent, ready } = counted();
    await ready("typescript");
    const streamed = show(newGrowing(), "typescript", "const a = 1;\nconst b = 2;");
    sent.length = 0;
    assert.equal(show(undefined, "typescript", "const a = 1;\nconst b = 2;"), streamed);
    assert.deepEqual(sent, []);
  });

  it("keeps nothing of an unmounted block and no cache entry per delta", async () => {
    const { highlighter, show, sent, ready } = counted();
    await ready("typescript");
    const growing = newGrowing();
    show(growing, "typescript", "const a");
    show(growing, "typescript", "const a = 1;");
    highlighter.release(growing);
    sent.length = 0;
    for (const code of ["const a", "const a = 1;"]) await new Promise((done) => void show(undefined, "typescript", code, done));
    assert.deepEqual(sent, ["const a", "const a = 1;"]);
  });

  it("builds one highlighter for any number of unknown or half-typed language names", async () => {
    const { show, loaded } = counted();
    for (const name of ["output", "ty", "text"]) show(newGrowing(), name, "a");
    assert.equal((await loaded()).length, 1);
  });

  it("shows plain text when a tokenisation throws, and colours the block again on the next delta", async (t) => {
    const log = t.mock.method(console, "error", () => {});
    let failing = false;
    const { show, ready } = counted((code) => failing && code === "co");
    await ready("typescript");
    const growing = newGrowing();
    show(growing, "typescript", "const a");
    failing = true;
    assert.equal(text(show(growing, "typescript", "const a = 1;\nco")), "const a = 1;\nco");
    failing = false;
    const next = "const a = 1;\ncon";
    assert.deepEqual(show(growing, "typescript", next)?.tokens, await full("typescript", next));
    assert.equal(log.mock.callCount(), 1);
  });

  it("stays plain and logs once when the tokeniser always throws, also on waking", async (t) => {
    const log = t.mock.method(console, "error", () => {});
    const { show, loaded } = counted(() => true);
    const growing = newGrowing();
    let woken = "";
    show(growing, "typescript", "const a", (result) => (woken = text(result)));
    await loaded();
    assert.equal(woken, "const a");
    for (const code of ["const a = 1;", "const a = 1;\nlet"]) assert.equal(text(show(growing, "typescript", code)), code);
    assert.equal(log.mock.callCount(), 1);
  });

  it("queues one tokenisation for callers that ask for the same closed block", async () => {
    const { show, sent, ready } = counted();
    await ready("typescript");
    await Promise.all([0, 1].map(() => new Promise((done) => void show(undefined, "typescript", "let twice;", done))));
    assert.deepEqual(sent, ["let twice;"]);
  });
});
