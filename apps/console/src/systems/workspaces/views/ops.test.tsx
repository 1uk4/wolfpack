/** Seams: CleanupDialog and RebuildDialog rendered against a fake Backend; demoOps fixtures. */
import { dom } from "../../../testing/dom.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CleanupDialog, RebuildDialog } from "./ops.tsx";
import { demoOps, demoTree } from "../../../shared/workspaces/fixtures.ts";
import type { Backend } from "../service.ts";

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
});
const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 5));
  });
async function mount(node: React.ReactNode): Promise<void> {
  const el = dom.document.createElement("div");
  dom.document.body.appendChild(el);
  root = createRoot(el as unknown as HTMLElement);
  await act(async () => {
    root!.render(node);
  });
  await flush();
}
const text = () => dom.document.body.textContent ?? "";
const button = (label: string) =>
  [...dom.document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label)) as HTMLButtonElement | undefined;
const click = (b: Element | undefined) =>
  act(async () => {
    b!.dispatchEvent(new Event("click", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 5));
  });
const be = (o: Partial<Backend>): Backend =>
  ({
    events: async function* () {
      await new Promise(() => undefined);
    },
    ...o,
  }) as unknown as Backend;

const plan = {
  token: "tok",
  expiresAt: 10_000,
  items: [
    { path: "/w/a", branch: "a", kind: "worktree", action: "remove-worktree+branch" as const, reasons: ["merged"] },
    { path: "/w/d", branch: "d", kind: "worktree", action: "report-only" as const, reasons: ["dirty"] },
  ],
};

describe("cleanup dialog", () => {
  it("never applies a refused item, and nothing is ticked when one is risky", async () => {
    const sent: string[][] = [];
    await mount(
      <CleanupDialog
        backend={be({
          cleanupPlan: async () => plan,
          cleanupApply: async (_w, _r, _t, p) => {
            sent.push(p);
            return { results: [] };
          },
        })}
        wolf="w"
        root="/w"
        onClose={() => undefined}
        onApplied={() => undefined}
        now={() => 0}
      />,
    );
    const boxes = [...dom.document.querySelectorAll("input[type=checkbox]")] as HTMLInputElement[];
    assert.deepEqual(
      boxes.map((b) => [b.checked, b.disabled]),
      [
        [false, false],
        [false, true],
      ],
    );
    assert.equal(button("Remove")!.disabled, true);
    boxes[0]!.checked = true;
    await click(boxes[0]);
    await click(button("Remove 1"));
    assert.deepEqual(sent, [["/w/a"]]);
  });
  it("blocks apply once the token expired and offers Re-check", async () => {
    let t = 0;
    let applied = 0;
    await mount(
      <CleanupDialog
        backend={be({
          cleanupPlan: async () => plan,
          cleanupApply: async () => {
            applied++;
            return { results: [] };
          },
        })}
        wolf="w"
        root="/w"
        onClose={() => undefined}
        onApplied={() => undefined}
        now={() => t}
      />,
    );
    t = 20_000;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1100));
    });
    assert.ok(button("Re-check"));
    assert.equal(button("Remove"), undefined);
    assert.equal(applied, 0);
  });
});

const rplan = {
  manifest: { name: "w", origin: "git@x:y.git", base: "main", setup: [{ run: ["pnpm", "install"], timeoutSec: 60 }], env: ["KEY_A"] },
  digest: "abcdef0123456789",
  manifestRef: "r",
  targetDir: "/w-rebuild",
  warnings: [],
};
const done = {
  jobId: "j",
  state: "done" as const,
  targetDir: "/t",
  digest: "d",
  manifestRef: "r",
  startedAt: 0,
  result: {
    ok: true,
    steps: [{ name: "install", ms: 3000, code: 0, timedOut: false, queueMs: 2000 }],
    cloneMs: 1,
    checkoutMs: 1,
    totalMs: 5000,
    timeToUsableMs: 4200,
    missingEnv: ["KEY_A"],
    warnings: [],
    stale: false,
  },
};

describe("cleanup from one row", () => {
  it("ticks only the matching removable branch and keeps the full list", async () => {
    await mount(
      <CleanupDialog
        focus="a"
        backend={be({
          cleanupPlan: async () => ({
            ...plan,
            items: [...plan.items, { path: "/w/b", branch: "b", kind: "worktree", action: "remove-worktree" as const, reasons: ["old"] }],
          }),
        })}
        wolf="w"
        root="/w"
        onClose={() => undefined}
        onApplied={() => undefined}
        now={() => 0}
      />,
    );
    const boxes = [...dom.document.querySelectorAll("input[type=checkbox]")] as HTMLInputElement[];
    assert.deepEqual(
      boxes.map((b) => b.checked),
      [true, false, false],
    );
  });
});

describe("rebuild dialog", () => {
  it("shows the plan and sends exactly its digest, never force", async () => {
    const calls: unknown[][] = [];
    await mount(
      <RebuildDialog
        backend={be({
          rebuildPlan: async () => rplan,
          rebuild: async (...a) => {
            calls.push(a);
            return { jobId: "j" };
          },
          rebuildJob: async () => done,
        })}
        wolf="w"
        root="/w"
        onClose={() => undefined}
      />,
    );
    for (const s of ["git@x:y.git", "pnpm install", "KEY_A", "/w-rebuild", "abcdef0123"]) assert.ok(text().includes(s), s);
    await click(button("Rebuild"));
    assert.deepEqual(calls, [["w", "/w", "abcdef0123456789", undefined]]);
  });
  it("asks for a new review when the manifest changed, without retrying", async () => {
    let starts = 0;
    let plans = 0;
    await mount(
      <RebuildDialog
        backend={be({
          rebuildPlan: async () => {
            plans++;
            return rplan;
          },
          rebuild: async () => {
            starts++;
            throw Object.assign(new Error("x"), { code: "preview_stale", details: { reason: "digest_mismatch" } });
          },
        })}
        wolf="w"
        root="/w"
        onClose={() => undefined}
      />,
    );
    await click(button("Rebuild"));
    assert.ok(text().includes("The workspace manifest changed since you reviewed it. Review again."));
    assert.deepEqual([starts, plans], [1, 2]);
  });
  it("reaches the done summary from a frame and from the poll", async () => {
    for (const mode of ["frame", "poll"]) {
      let n = 0;
      const events =
        mode === "frame"
          ? async function* () {
              yield { type: "workspace.rebuild", jobId: "j", phase: "done", at: "" };
              await new Promise(() => undefined);
            }
          : undefined;
      await mount(
        <RebuildDialog
          pollMs={20}
          backend={be({
            ...(events ? { events } : {}),
            rebuildPlan: async () => rplan,
            rebuild: async () => ({ jobId: "j" }),
            rebuildJob: async () => (++n > 1 || mode === "frame" ? done : { ...done, state: "running" as const, result: undefined }),
          } as never)}
          wolf="w"
          root="/w"
          onClose={() => undefined}
        />,
      );
      await click(button("Rebuild"));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 80));
      });
      assert.ok(text().includes("4.2 s"), mode);
      assert.ok(text().includes("waited 2.0 s in queue") && text().includes("KEY_A"), mode);
      act(() => root?.unmount());
      root = undefined;
    }
  });
});

describe("demo fixtures", () => {
  it("plans one refused item, a three-step rebuild, flags the first wolfpack start as changed, and drops removed branches", async () => {
    const o = demoOps();
    const c = await o.cleanupPlan("w", "/r");
    assert.deepEqual(
      c.items.map((i) => i.action),
      ["remove-worktree+branch", "remove-worktree", "report-only"],
    );
    const p1 = await o.rebuildPlan("w", "/wolfpack");
    assert.equal(p1.manifest.setup.length, 3);
    assert.deepEqual(p1.manifest.env, ["ANTHROPIC_API_KEY"]);
    await assert.rejects(o.rebuild("w", "/wolfpack", p1.digest), (e: { details?: { reason?: string } }) => e.details?.reason === "digest_mismatch");
    const p2 = await o.rebuildPlan("w", "/wolfpack");
    assert.notEqual(p2.digest, p1.digest);
    assert.match((await o.rebuild("w", "/wolfpack", p2.digest)).jobId, /^demo-job/);
    const branches = (t: unknown): string[] => {
      const n = t as { branch: string; children: unknown[] };
      return [n.branch, ...n.children.flatMap(branches)];
    };
    assert.ok(branches(demoTree("/r")).includes("spike/graph-layout"));
    await o.cleanupApply("w", "/r", "demo-token", [c.items[0]!.path]);
    assert.ok(!branches(demoTree("/r")).includes("spike/graph-layout"));
  });

  it("says the plan is not available yet when an old wolf answers 404", async () => {
    const nf = async () => {
      throw Object.assign(new Error("Not Found"), { status: 404 });
    };
    await mount(<CleanupDialog backend={be({ cleanupPlan: nf })} wolf="w" root="/w" onClose={() => undefined} onApplied={() => undefined} now={() => 0} />);
    assert.match(text(), /Not available until this wolf is updated\./);
    act(() => root?.unmount());
    await mount(<RebuildDialog backend={be({ rebuildPlan: nf })} wolf="w" root="/w" onClose={() => undefined} />);
    assert.match(text(), /Not available until this wolf is updated\./);
  });
});
