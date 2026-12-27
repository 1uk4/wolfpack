import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { newSkillText, readSkillFields, writeSkillFields } from "./skill-text.ts";

const TEXT = '---\r\nname: notes\r\nallowed-tools: read, bash\r\ndescription: "Old words"\r\nmetadata:\r\n  team: a\r\n---\r\n\r\nStep one.\r\nStep two.\r\n';

describe("skill text", () => {
  it("returns the same bytes when nothing was changed", () => {
    const f = readSkillFields(TEXT)!;
    assert.deepEqual(f, { description: "Old words", body: "Step one.\nStep two.\n" });
    assert.equal(writeSkillFields(TEXT, f), TEXT);
  });

  it("changes only the description line and keeps unknown frontmatter and the body", () => {
    assert.equal(writeSkillFields(TEXT, { ...readSkillFields(TEXT)!, description: "New words" }), TEXT.replace('"Old words"', '"New words"'));
  });

  it("keeps the frontmatter and line endings when the instructions change", () => {
    assert.equal(writeSkillFields(TEXT, { description: "Old words", body: "Only step.\n" }), TEXT.replace("Step one.\r\nStep two.\r\n", "Only step.\r\n"));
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
    assert.equal(newSkillText("triage", { description: "Sort the inbox", body: "Do it." }), "---\nname: triage\ndescription: Sort the inbox\n---\n\nDo it.\n");
  });

  it("ends the frontmatter at the same line as the protocol, even with trailing space", () => {
    const text = "---\ndescription: a\n--- \nIntro.\n---\nMore.\n";
    assert.deepEqual(readSkillFields(text), { description: "a", body: "Intro.\n---\nMore.\n" });
    assert.equal(writeSkillFields(text, { description: "a", body: "New.\n" }), "---\ndescription: a\n--- \nNew.\n");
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
      assert.equal(readSkillFields(newSkillText("a", { description, body: "x" }))?.description, description);
  });
});
