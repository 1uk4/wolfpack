/** Seam: ThreadGitRow, the header's second row (TH-02.1/.2/.5/.6): chips, counts, copy tick, details dialog, and the ops the hub lacks shown disabled. Fake SDK, real data layer, in a DOM. */
import { act } from "react";
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { mountView, tick, text, unmountView } from "../../../testing/mount-view.tsx";

const { ThreadGitRow } = await import("./thread-git-row.tsx");
afterEach(() => {
  mock.timers.reset();
  unmountView();
});

const GIT = { branch: "feat/alpha-lamp", base: "wolf/wolf2", ahead: 2, behind: 1, dirty: true, changed: 3, head: { sha: "abc1234", subject: "Fix the lamp" } };
const ctx = { id: "alpha/t1" } as never;
const row = (git: unknown) => ({ threads: { git: async () => git } });
const q = (_host: Element, id: string) => document.body.querySelector(`[data-testid=${id}]`);

describe("thread-git-row", () => {
  it("shows base → branch, worktree badge and the counts in a 28px row", async () => {
    const m = await mountView(<ThreadGitRow ctx={ctx} />, { hash: "#/", api: row(GIT) });
    const r = q(m.host, "thread-git-row");
    assert.ok(r?.className.includes("h-7"));
    assert.match(text(r!), /wolf\/wolf2/);
    assert.match(text(r!), /feat\/alpha-lamp/);
    assert.match(text(r!), /worktree/);
    assert.match(text(r!), /±3/);
    assert.match(text(r!), /↑2/);
    assert.match(text(r!), /↓1/);
  });
  it("renders nothing without a git workspace", async () => {
    const m = await mountView(<ThreadGitRow ctx={ctx} />, { hash: "#/", api: row({ worktree: null }) });
    assert.equal(q(m.host, "thread-git-row"), null);
  });
  it("opens a popover with the head commit, ticks copied, and lists the missing ops as disabled", async () => {
    let copied = "";
    Object.defineProperty(globalThis.navigator, "clipboard", {
      value: {
        writeText: async (s: string) => {
          copied = s;
        },
      },
      configurable: true,
    });
    const m = await mountView(<ThreadGitRow ctx={ctx} />, { hash: "#/", api: row(GIT) });
    await act(async () => {
      (q(m.host, "thread-git-button") as HTMLElement).click();
      await tick();
    });
    assert.match(text(q(m.host, "thread-git-popover")!), /Fix the lamp/);
    await act(async () => {
      (q(m.host, "thread-git-copy") as HTMLElement).click();
      await tick();
    });
    assert.equal(copied, "feat/alpha-lamp");
    assert.match(text(q(m.host, "thread-git-popover")!), /Copied/);
    const gap = document.body.querySelector("button[aria-label='Branch history']") as HTMLButtonElement;
    assert.equal(gap.disabled, true);
  });
  it("opens the Git workspace details dialog from the popover", async () => {
    const m = await mountView(<ThreadGitRow ctx={ctx} />, { hash: "#/", api: row(GIT) });
    await act(async () => {
      (q(m.host, "thread-git-button") as HTMLElement).click();
      await tick();
    });
    await act(async () => {
      (q(m.host, "thread-git-details") as HTMLElement).click();
      await tick();
    });
    const d = m.host.ownerDocument.querySelector("[role=dialog][aria-label='Git workspace']");
    assert.match(text(d!), /feat\/alpha-lamp/);
  });
});
