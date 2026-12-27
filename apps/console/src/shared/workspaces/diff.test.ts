import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { commonIndent, parseUnifiedDiff } from "./diff.ts";

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@ function f
 keep
-old
+new
+extra
 tail
@@ -10,2 +11,2 @@
 x
-y
+z
`;

describe("parseUnifiedDiff", () => {
  it("numbers added, removed and context lines per hunk and counts +/-", () => {
    const d = parseUnifiedDiff(DIFF);
    assert.equal(d.added, 3);
    assert.equal(d.removed, 2);
    assert.equal(d.hunks.length, 2);
    assert.equal(d.hunks[0]!.header, "@@ -1,3 +1,4 @@ function f");
    assert.deepEqual(
      d.hunks[0]!.lines.map((l) => [l.kind, l.oldNo, l.newNo, l.text]),
      [
        ["ctx", 1, 1, "keep"],
        ["del", 2, null, "old"],
        ["add", null, 2, "new"],
        ["add", null, 3, "extra"],
        ["ctx", 3, 4, "tail"],
      ],
    );
    assert.equal(d.hunks[1]!.lines[2]!.newNo, 12);
  });
  it("flags a binary diff and an empty one", () => {
    assert.equal(parseUnifiedDiff("Binary files a/x.png and b/x.png differ\n").binary, true);
    assert.deepEqual(parseUnifiedDiff(""), { hunks: [], added: 0, removed: 0, binary: false });
  });
});

describe("commonIndent", () => {
  const line = (text: string) => ({ kind: "ctx" as const, oldNo: 1, newNo: 1, text });
  it("is the leading whitespace every non-blank line of the hunk shares", () => {
    assert.equal(commonIndent([line("\t\t\t{a}"), line("\t\t\t\t<div"), line(""), line("\t\t\t  b")]), "\t\t\t");
  });
  it("is empty when one line starts at column zero or indents differ in kind", () => {
    assert.equal(commonIndent([line("\tx"), line("y")]), "");
    assert.equal(commonIndent([line("\tx"), line("  y")]), "");
  });
  it("is empty for a hunk of blank lines", () => {
    assert.equal(commonIndent([line(""), line("   ")]), "");
  });
});
