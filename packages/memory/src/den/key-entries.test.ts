import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { keyEntryLines } from "./key-entries.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Frontmatter shaped like the real mirror: full ids, quoted titles, `kind:` and `status:` fields. */
function fixture(entries: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), "key-entries-"));
  dirs.push(d);
  for (const [id, fm] of Object.entries(entries)) writeFileSync(join(d, `${id}.md`), `---\nid: ${id}\n${fm}\n---\nbody\n`);
  return d;
}

it("ranks process, reference, policy, anchored, then other kinds by recency; drops changelog, incident, non-live, untitled and 'work <domain> <id>' titles", () => {
  const d = fixture({
    "kb-x-new": 'title: "Newest decision"\nkind: decision\nstatus: live\nupdated: 2026-12-01',
    "kb-x-old": 'title: "Older decision"\nkind: decision\nupdated: 2026-01-01',
    "kb-x-pol": 'title: "A policy"\nkind: policy\nupdated: 2026-12-02',
    "kb-x-ref": 'title: "A reference"\nkind: reference\nupdated: 2025-01-01',
    "kb-x-proc": 'title: "Release \\"deploy\\" process"\nkind: process\nupdated: 2024-01-01',
    "kb-x-anc": 'title: "Anchored subject"\nkind: architecture\nanchor: subj\nupdated: 2023-01-01',
    "kb-x-log": 'title: "Changes"\nkind: changelog\nupdated: 2026-12-03',
    "kb-x-inc": 'title: "Outage"\nkind: incident\nupdated: 2026-12-03',
    "kb-x-dead": 'title: "Retired"\nkind: process\nstatus: archived\nupdated: 2026-12-03',
    "kb-x-none": "kind: process\nupdated: 2026-01-01",
    "kb-x-junk": 'title: "work wolfpack UBQN0vo"\nkind: process\nupdated: 2026-12-04',
  });
  expect(keyEntryLines(d)).toEqual([
    '- Release "deploy" process (kb-x-proc)',
    "- A reference (kb-x-ref)",
    "- A policy (kb-x-pol)",
    "- Anchored subject (kb-x-anc)",
    "- Newest decision (kb-x-new)",
    "- Older decision (kb-x-old)",
  ]);
});

it("stops at the character budget and the count cap; missing dir gives nothing", () => {
  const d = fixture({ "kb-a": 'title: "Aaaa"\nkind: process', "kb-b": 'title: "Bbbb"\nkind: process', "kb-c": 'title: "Cccc"\nkind: process' });
  expect(keyEntryLines(d, 40)).toEqual(["- Aaaa (kb-a)", "- Bbbb (kb-b)"]);
  expect(keyEntryLines(d, 3000, 1)).toEqual(["- Aaaa (kb-a)"]);
  expect(keyEntryLines(join(d, "nope"))).toEqual([]);
});

it("orders within a tier by id, so touching an entry's updated date does not reorder", () => {
  const d = fixture({ "kb-b": 'title: "B"\nkind: decision\nupdated: 2020-01-01', "kb-a": 'title: "A"\nkind: decision\nupdated: 2026-01-01' });
  const before = keyEntryLines(d);
  expect(before).toEqual(["- A (kb-a)", "- B (kb-b)"]);
  writeFileSync(join(d, "kb-b.md"), '---\nid: kb-b\ntitle: "B"\nkind: decision\nupdated: 2030-01-01\n---\n');
  expect(keyEntryLines(d)).toEqual(before);
});

it("returns fresh output after an entry is added (new dir signature)", () => {
  const d = fixture({ "kb-a": 'title: "A"\nkind: process' });
  expect(keyEntryLines(d)).toEqual(["- A (kb-a)"]);
  writeFileSync(join(d, "kb-b.md"), '---\nid: kb-b\ntitle: "B"\nkind: process\n---\n');
  const t = new Date(Date.now() + 5000);
  utimesSync(d, t, t);
  expect(keyEntryLines(d)).toEqual(["- A (kb-a)", "- B (kb-b)"]);
});

it("parses only top-level fields: skips nested keys and block-scalar titles, handles '' escapes, CRLF, long titles, and continues past a line that does not fit", () => {
  const d = mkdtempSync(join(tmpdir(), "key-entries-"));
  dirs.push(d);
  const w = (id: string, fm: string) => writeFileSync(join(d, `${id}.md`), `---\r\nid: ${id}\r\n${fm.replace(/\n/g, "\r\n")}\r\n---\r\n`);
  w("kb-1", "meta:\n  title: nested\nkind: process");
  w("kb-2", "title: >\n  folded\nkind: process");
  w("kb-3", "title: 'It''s here'\nkind: process");
  w("kb-4", `title: "${"x".repeat(300)}"\nkind: process`);
  w("kb-5", "title: Short\nkind: reference");
  expect(keyEntryLines(d, 100)).toEqual(["- It's here (kb-3)", "- Short (kb-5)"]);
  expect(keyEntryLines(d)[1]).toBe(`- ${"x".repeat(99)}… (kb-4)`);
});
