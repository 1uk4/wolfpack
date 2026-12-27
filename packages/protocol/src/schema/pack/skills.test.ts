import { describe, expect, it } from "vitest";
import { SkillIdSchema, isTypedOnlySkill, parseSkillFrontmatter, validateSkillText } from "./skills.js";

const skill = (front: string) => `---\n${front}\n---\nDo the thing.\n`;

describe("skill shape", () => {
  it("accepts slugs of 1 to 48 lower-case characters and nothing path-like", () => {
    for (const ok of ["a", "release-notes", "9to5", "a".repeat(48)]) expect(SkillIdSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["", "-a", "A", "a_b", "a.b", "..", "a/b", "a".repeat(49)]) expect(SkillIdSchema.safeParse(bad).success, bad).toBe(false);
  });

  it("reads name and description, keeping the id as the default name", () => {
    expect(validateSkillText("notes", skill('name: "Notes"\ndescription: Write notes\nextra: kept'))).toEqual({
      ok: true,
      name: "Notes",
      description: "Write notes",
    });
    expect(validateSkillText("notes", skill("description: Write notes"))).toEqual({ ok: true, name: "notes", description: "Write notes" });
    expect(parseSkillFrontmatter("no frontmatter")).toEqual({});
  });

  it("is typed only when disable-model-invocation is true, in any case", () => {
    const typed = (front: string) => isTypedOnlySkill(skill(front));
    expect(["true", "True", "TRUE", '"true"'].map((v) => typed(`disable-model-invocation: ${v}`))).toEqual([true, true, true, true]);
    expect(["false", "yes", ""].map((v) => typed(`disable-model-invocation: ${v}`))).toEqual([false, false, false]);
    expect(typed("description: d")).toBe(false);
    expect(["true # reason", '"true" # reason', "True\t# reason"].map((v) => typed(`disable-model-invocation: ${v}`))).toEqual([true, true, true]);
    expect(["false # true", "true#reason", "# true"].map((v) => typed(`disable-model-invocation: ${v}`))).toEqual([false, false, false]);
    expect(parseSkillFrontmatter(skill("description: Fix # 12")).description).toBe("Fix # 12");
  });

  it("refuses text without frontmatter or a single-line description", () => {
    for (const text of ["just text", skill("name: x"), skill("description:"), skill("description: one\n  two"), skill("description: one\n\n  two")])
      expect(validateSkillText("x", text), text).toMatchObject({ ok: false, reason: "invalid" });
  });

  it("refuses block scalars with a message that says so", () => {
    for (const marker of [">", "|", ">-", "|2"])
      expect(validateSkillText("x", skill(`description: ${marker}\n  folded`))).toMatchObject({
        ok: false,
        reason: "invalid",
        message: expect.stringContaining("block scalar"),
      });
  });

  it("refuses block scalar headers with indicators or comments, but not a quoted text starting with >", () => {
    for (const marker of ["> # note", "|- # note", ">-", "|+", ">2"])
      expect(validateSkillText("x", skill(`description: ${marker}`)), marker).toMatchObject({ ok: false, reason: "invalid" });
    expect(validateSkillText("x", skill('description: "> # note"'))).toMatchObject({ ok: true, description: "> # note" });
  });

  it("caps the text at 64 KB of UTF-8 bytes", () => {
    const head = skill("description: d");
    const fits = head + "a".repeat(65536 - head.length);
    expect(validateSkillText("x", fits)).toMatchObject({ ok: true });
    expect(validateSkillText("x", `${fits}a`)).toMatchObject({ ok: false, reason: "too_large" });
    expect(validateSkillText("x", head + "é".repeat(33000))).toMatchObject({ ok: false, reason: "too_large" });
  });
});
