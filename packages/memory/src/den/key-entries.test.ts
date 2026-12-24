import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
