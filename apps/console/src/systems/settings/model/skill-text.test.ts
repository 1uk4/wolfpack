import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newSkillText, readSkillFields, writeSkillFields } from "./skill-text.ts";

const TEXT = '---\r\nname: notes\r\nallowed-tools: read, bash\r\ndescription: "Old words"\r\nmetadata:\r\n  team: a\r\n---\r\n\r\nStep one.\r\nStep two.\r\n';

describe("skill text", () => {
  it("returns the same bytes when nothing was changed", () => {
    const f = readSkillFields(TEXT)!;
    assert.deepEqual(f, { description: "Old words", body: "Step one.\nStep two.\n", typedOnly: false });
    assert.equal(writeSkillFields(TEXT, f), TEXT);
  });

  it("changes only the description line and keeps unknown frontmatter and the body", () => {
    assert.equal(writeSkillFields(TEXT, { ...readSkillFields(TEXT)!, description: "New words" }), TEXT.replace('"Old words"', '"New words"'));
  });

  it("keeps the frontmatter and line endings when the instructions change", () => {
    assert.equal(
      writeSkillFields(TEXT, { description: "Old words", body: "Only step.\n", typedOnly: false }),
      TEXT.replace("Step one.\r\nStep two.\r\n", "Only step.\r\n"),
    );
  });

  it("refuses to map frontmatter it cannot rewrite safely", () => {
    for (const bad of [
      "no frontmatter",
      "---\ndescription: |\n  two\n  lines\n---\nx",
      "---\ndescription: a\ndescription: b\n---\nx",
      '---\ndescription: "a \\" b"\n---\nx',
      "---\nname: x\n---\nno description line",
    ])
      assert.equal(readSkillFields(bad), null, bad);
  });

  it("writes a new skill's frontmatter from the id and description", () => {
    assert.equal(
      newSkillText("triage", { description: "Sort the inbox", body: "Do it.", typedOnly: false }),
      "---\nname: triage\ndescription: Sort the inbox\n---\n\nDo it.\n",
    );
  });

  it("ends the frontmatter at the same line as the protocol, even with trailing space", () => {
    const text = "---\ndescription: a\n--- \nIntro.\n---\nMore.\n";
    assert.deepEqual(readSkillFields(text), { description: "a", typedOnly: false, body: "Intro.\n---\nMore.\n" });
    assert.equal(writeSkillFields(text, { description: "a", body: "New.\n", typedOnly: false }), "---\ndescription: a\n--- \nNew.\n");
  });

  it("shows the raw text when the name or description goes on over an indented line, which a save would refuse", () => {
    for (const bad of [
      "---\nname: notes\n  more\ndescription: a\n---\nx",
      "---\nname: notes\n\n  more\ndescription: a\n---\nx",
      "---\ndescription: a\n\n  more\n---\nx",
      "---\nname: |\ndescription: a\n---\nx",
    ])
      assert.equal(readSkillFields(bad), null, bad);
  });

  it("reads back a typed description that starts like YAML syntax", () => {
    for (const description of ["*bold* words", "[draft] notes", "& more", "> quoted", '* say "hi"'])
      assert.equal(readSkillFields(newSkillText("a", { description, body: "x", typedOnly: false }))?.description, description);
  });

  it("adds the typed-only key when switched on and removes only that line when switched off", () => {
    const on = writeSkillFields(TEXT, { ...readSkillFields(TEXT)!, typedOnly: true });
    assert.equal(on, TEXT.replace("  team: a\r\n", "  team: a\r\ndisable-model-invocation: true\r\n"));
    assert.equal(readSkillFields(on)!.typedOnly, true);
    assert.equal(writeSkillFields(on, { ...readSkillFields(on)!, typedOnly: false }), TEXT);
    const first = "---\ndisable-model-invocation: TRUE\ndescription: a\nextra: 1\n---\nx";
    assert.equal(writeSkillFields(first, { ...readSkillFields(first)!, typedOnly: false }), "---\ndescription: a\nextra: 1\n---\nx");
    const off = "---\ndisable-model-invocation: false\ndescription: a\n---\nx";
    assert.equal(writeSkillFields(off, { ...readSkillFields(off)!, typedOnly: true }), off.replace("false", "true"));
    assert.equal(newSkillText("a", { description: "d", body: "", typedOnly: true }), "---\nname: a\ndescription: d\ndisable-model-invocation: true\n---\n\n");
  });

  it("gives back the original bytes after the switch goes on and off, wherever the key sits", () => {
    const KEY = "disable-model-invocation: true";
    const file = (lines: string[], eol: string) => ["---", ...lines, "---", "x"].join(eol);
    const set = (text: string, typedOnly: boolean) => writeSkillFields(text, { ...readSkillFields(text)!, typedOnly });
    for (const eol of ["\n", "\r\n"]) {
      for (const [before, after] of [
        [
          [KEY, "description: a", ""],
          ["description: a", ""],
        ],
        [
          ["description: a", KEY, ""],
          ["description: a", ""],
        ],
        [
          ["description: a", "", KEY],
          ["description: a", ""],
        ],
        [[KEY, "description: a"], ["description: a"]],
        [
          ["name: n", KEY, "description: a"],
          ["name: n", "description: a"],
        ],
        [["description: a", KEY], ["description: a"]],
      ] as const)
        assert.equal(set(file([...before], eol), false), file([...after], eol), JSON.stringify([eol, before]));
      for (const lines of [["description: a"], ["description: a", ""], ["name: n", "", "description: a", "", ""]]) {
        const text = file(lines, eol);
        assert.equal(set(set(text, true), false), text, JSON.stringify(text));
      }
    }
  });

  it("keeps a trailing comment when it rewrites the typed-only line, and drops it with the line", () => {
    const off = "---\ndisable-model-invocation: false # why\ndescription: a\n---\nx";
    const on = writeSkillFields(off, { ...readSkillFields(off)!, typedOnly: true });
    assert.equal(on, off.replace("false", "true"));
    assert.equal(writeSkillFields(on, { ...readSkillFields(on)!, typedOnly: false }), "---\ndescription: a\n---\nx");
  });

  it("switching on rewrites only the key's own line in CRLF and mixed-ending files", () => {
    for (const text of [
      "---\r\ndisable-model-invocation: false # why\r\ndescription: a\r\n---\r\nx\r\n",
      "---\r\nname: n\ndisable-model-invocation: false # why\r\ndescription: a\nextra: 1\r\n---\nx",
      "---\nname: n\r\ndescription: a\r\ndisable-model-invocation: false # why\n---\r\nx",
    ])
      assert.equal(writeSkillFields(text, { ...readSkillFields(text)!, typedOnly: true }), text.replace("false # why", "true # why"), JSON.stringify(text));
  });
});
