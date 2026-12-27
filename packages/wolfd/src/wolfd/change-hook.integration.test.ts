import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createChangeTracker } from "@wolfpack/workspaces";
import { clearChangeHook, setChangeHook, trackWriteTool, type ChangeHook } from "@wolfpack/engine/tools/change-hook.js";
import { markConversationThread } from "@wolfpack/engine/tools/fence.js";

const dirs: string[] = [];
let hook: ChangeHook | undefined;
afterEach(() => {
  if (hook) clearChangeHook(hook);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("change hook timeout", () => {
  it("lets the write run on time and never records a late snapshot of post-write content", async () => {
    const root = mkdtempSync(join(tmpdir(), "chg-root-"));
    const den = mkdtempSync(join(tmpdir(), "chg-den-"));
    dirs.push(root, den);
    const file = join(root, "f.txt");
    writeFileSync(file, "before\n");
    const tracker = createChangeTracker({ denDir: den });
    const set = tracker.openSet({ threadId: "t1", root });
    let slowDone!: Promise<void>;
    hook = {
      touch: (_t, abs, signal) =>
        (slowDone = (async () => {
          await new Promise((r) => setTimeout(r, 120));
          await tracker.noteTouch(set.id, abs, signal);
        })()),
      bash: async () => undefined,
    };
    setChangeHook(hook, { timeoutMs: 20 });
    markConversationThread("conv-1", "t1");
    const tool = trackWriteTool({
      execute: async () => {
        writeFileSync(file, "after\n");
        return "ok";
      },
    });
    const t0 = Date.now();
    await (tool.execute as (...a: unknown[]) => Promise<unknown>)({ path: file }, { env: { cwd: root }, conversationId: "conv-1" }, undefined);
    expect(Date.now() - t0).toBeLessThan(100);
    await slowDone;
    await tracker.refresh(set.id, [file]);
    // Unknown pre-image (non-git root): M with no counts. A wrong snapshot of "after" would make the file look unchanged.
    expect(tracker.getSet(set.id)!.files).toEqual([{ path: "f.txt", status: "M", added: 0, removed: 0, binary: false, source: "watcher" }]);
  });
});
