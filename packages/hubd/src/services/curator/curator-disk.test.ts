/** curator disk behaviour: the hub sweep writer writes no file itself; it only reads the current entry file to decide create / update / nothing. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubSweepWriter } from "./curator.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

function setup(existing?: string) {
  const dir = mkdtempSync(join(tmpdir(), "curator-disk-"));
  tmp.push(dir);
  const roots = { kbBase: join(dir, "kb"), kbRoot: join(dir, "kb"), opsRoot: dir } as never;
  mkdirSync(join(dir, "kb", "domains", "alpha", "entries"), { recursive: true });
  if (existing !== undefined) writeFileSync(join(dir, "kb", "domains", "alpha", "entries", "kb-alpha-1.md"), existing);
  const commits: unknown[] = [];
  const w = createHubSweepWriter({
    commit: async (_actor: unknown, req: unknown) => void commits.push(req) as never,
    exclusive: async (fn: () => unknown) => fn(),
  } as never);
  return { dir, roots, commits, w };
}

describe("curator sweep writer disk reads", () => {
  it("commits a create (prevHash null) when the entry file is absent", async () => {
    const t = setup();
    await t.w.patchEntry(t.roots, "alpha", "kb-alpha-1", "new\n");
    expect(t.commits).toEqual([
      {
        changes: [
          {
            op: "create",
            domain: "alpha",
            path: "entries/kb-alpha-1.md",
            content: "new\n",
            contentHash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
            prevHash: null,
          },
        ],
      },
    ]);
  });

  it("commits an update with the hash of the bytes on disk, and writes no file itself", async () => {
    const t = setup("old\n");
    await t.w.patchEntry(t.roots, "alpha", "kb-alpha-1", "new\n");
    const c = (t.commits[0] as { changes: { op: string; prevHash: string }[] }).changes[0];
    expect(c.op).toBe("update");
    expect(c.prevHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(readdirSync(join(t.dir, "kb", "domains", "alpha", "entries"))).toEqual(["kb-alpha-1.md"]);
    expect(readdirSync(t.dir).sort()).toEqual(["kb"]);
  });

  it("commits nothing when the file already holds the content", async () => {
    const t = setup("same\n");
    await t.w.patchEntry(t.roots, "alpha", "kb-alpha-1", "same\n");
    expect(t.commits).toEqual([]);
  });
});
