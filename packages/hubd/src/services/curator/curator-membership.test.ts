/** On start the curator logs one line saying whether _sections.json entryIds agree with the entries' section lines (read-only; the first tick heals). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCurator } from "./curator.js";

const tmp: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

function startWith(entryIds: string[]): string[] {
  const dir = mkdtempSync(join(tmpdir(), "curator-member-"));
  tmp.push(dir);
  const roots = { opsRoot: join(dir, "ops"), kbBase: join(dir, "base"), denLocal: join(dir, "den") } as any;
  mkdirSync(join(roots.kbBase, "domains", "wp", "entries"), { recursive: true });
  mkdirSync(join(roots.denLocal, "sections"), { recursive: true });
  writeFileSync(join(roots.kbBase, "domains", "wp", "entries", "a.md"), "---\nid: a\ntitle: a\nsection: s1\n---\nbody");
  writeFileSync(join(roots.denLocal, "sections", "_sections.json"), JSON.stringify([{ id: "s1", domain: "wp", entryIds }]));
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((m: unknown) => {
    lines.push(String(m));
  });
  const c = createCurator({
    dataDir: dir,
    roots,
    inboxRoot: join(dir, "ops", "contributions"),
    receiptsRoot: join(dir, "ops", "receipts"),
    commit: async () => ({}) as any,
    exclusive: async (fn) => fn(),
    emit: () => {},
    options: { enabled: true, pollMs: 600_000, warmSdk: async () => {} },
  });
  mkdirSync(join(dir, "ops", "contributions"), { recursive: true });
  c.start();
  void c.close();
  return lines.filter((l) => l.includes("[curator] membership"));
}

describe("curator start: membership line", () => {
  it("reports the disagreement count per domain, and agreement when there is none", () => {
    expect(startWith([])).toEqual(["[curator] membership: 1 entries in 1 domain(s), disagreements: wp=1 (the first tick heals them)"]);
    expect(startWith(["a"])).toEqual(["[curator] membership: 1 entries in 1 domain(s), entryIds agree with the section lines"]);
  });
});
