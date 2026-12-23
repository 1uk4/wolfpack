/** A row shows an icon named by its type (title and aria-label), the wolf mark, a ×N count, and fills the width. */
import "../../../testing/dom";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";

const { ActivityHistoryView } = await import("./activity-history-view.tsx");
let root: Root | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("activity row", () => {
  it("draws a typed icon, a wolf mark, a merged count, and no max-width cap", async () => {
    const mk = (id: string, ts: number) => ({ id, source: "activity", ts, verb: "memory-observe", actor: { kind: "wolf", wolf: "alpha" }, domain: "d1" });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(
        <ActivityHistoryView status="ready" rows={[mk("1", 2), mk("2", 1)] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />,
      ),
    );
    const rows = document.querySelectorAll('[data-testid="activity-row"]');
    assert.equal(rows.length, 1);
    const icon = rows[0]!.querySelector("button[aria-label]")!;
    assert.equal(icon.getAttribute("aria-label"), "memory-observe: Memory observation: the wolf noted something from this conversation into its pool.");
    assert.ok(rows[0]!.querySelector('[data-testid="orchestrator-icon"]'));
    assert.match(rows[0]!.textContent ?? "", /×2/);
    assert.doesNotMatch(document.querySelector('[data-testid="activity-history"]')!.className, /max-w-/);
  });
  it("a subagent row names the subagent, not the parent thread", async () => {
    const row = {
      id: "s1",
      source: "activity",
      ts: 1,
      verb: "subagent-spawned",
      actor: { kind: "subagent", wolf: "alpha", threadId: "alpha/sub-1", subagent: "scout-x", parentThreadId: "alpha/home" },
      target: { kind: "thread", id: "alpha/home" },
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />),
    );
    const text = document.querySelector('[data-testid="activity-row"]')!.textContent ?? "";
    assert.match(text, /scout-x/);
    assert.doesNotMatch(text, /alpha\/home/);
  });
  it("lays a row out in two compact lines: icon on the left, wolf over title, domain over time on the right", async () => {
    const row = {
      id: "w1",
      source: "activity",
      ts: Date.now() - 60_000,
      verb: "contribution",
      actor: { kind: "wolf", wolf: "alpha" },
      target: { kind: "work-item", id: "work-acme-x", title: "A long title" },
      workspace: "acme",
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />),
    );
    const li = document.querySelector('[data-testid="activity-row"]')!;
    assert.ok(li.firstElementChild!.matches("button[aria-label]"), "the type icon comes first");
    const top = li.querySelector('[data-testid="activity-row-top"]')!;
    const bottom = li.querySelector('[data-testid="activity-row-bottom"]')!;
    assert.match(top.textContent ?? "", /alpha/);
    assert.match(top.textContent ?? "", /acme/);
    assert.match(bottom.textContent ?? "", /A long title/);
    assert.ok(bottom.querySelector("time"), "the time sits on the second line");
  });
  it("a resumed subagent row keeps the subagent name and adds a resumed badge", async () => {
    const row = {
      id: "r1",
      source: "activity",
      ts: 1,
      verb: "subagent-resumed",
      actor: { kind: "subagent", wolf: "alpha", threadId: "alpha/sub-1", subagent: "scout-x", parentThreadId: "alpha/home" },
      target: { kind: "thread", id: "alpha/home" },
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />),
    );
    assert.equal(document.querySelector('[data-testid="activity-open-subagent"]')!.textContent, "scout-x");
    assert.equal(document.querySelector('[data-testid="activity-resumed-badge"]')?.textContent, "resumed");
  });
});

describe("subagent row bot icon", () => {
  it("puts a Bot icon right before the subagent name", async () => {
    const row = {
      id: "b1",
      source: "activity",
      ts: 1,
      verb: "subagent-spawned",
      actor: { kind: "subagent", wolf: "alpha", threadId: "alpha/sub-1", subagent: "scout-x", parentThreadId: "alpha/home" },
      target: { kind: "thread", id: "alpha/home" },
    };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />),
    );
    const link = document.querySelector('[data-testid="activity-open-subagent"]')!;
    const bot = link.previousElementSibling!;
    assert.ok(bot.matches("svg.lucide-bot"), "a Bot icon sits before the name");
    assert.equal(bot.getAttribute("aria-hidden"), "true");
  });
});

describe("work item row title", () => {
  it("shows the resolved title for a work target without one, the id until then", async () => {
    const { WorkChipProvider } = await import("../../../shared/ui/work-id-chip.tsx");
    // Radix's presence and popper need these; the shared test DOM leaves them out.
    const g = globalThis as Record<string, unknown>;
    g.getComputedStyle ??= () => ({ animationName: "none", display: "block", getPropertyValue: () => "" });
    g.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    const row = {
      id: "t1",
      source: "activity",
      ts: 1,
      verb: "shipped",
      actor: { kind: "wolf", wolf: "alpha" },
      target: { kind: "work-item", id: "work-acme-abc1234" },
    };
    const load = async () => ({ title: "Ship the gamma report", kind: "task", stage: "done" });
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(
        <WorkChipProvider href={(i) => `#${i}`} load={load}>
          <ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} onOpenWork={() => {}} />
        </WorkChipProvider>,
      ),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    const link = document.querySelector('[data-testid="activity-open-work"]')!;
    assert.equal(link.textContent, "Ship the gamma report");
  });
  it("the type icon has no native title: it would double the tooltip on hover (the tap-to-open is checked in a browser; Radix's popper needs a real layout)", async () => {
    const row = { id: "t1", source: "activity", ts: 1, verb: "shipped", actor: { kind: "wolf", wolf: "alpha" }, domain: "d1" };
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(<ActivityHistoryView status="ready" rows={[row] as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />),
    );
    const icon = document.querySelector('[data-testid="activity-row"] button[aria-label]') as HTMLElement;
    assert.equal(icon.getAttribute("title"), null);
  });
});

describe("memory rows name the topic and the outcome", () => {
  const promote = {
    id: "p1",
    source: "activity",
    ts: 4,
    verb: "memory-promote",
    actor: { kind: "wolf", wolf: "alpha" },
    target: { kind: "domain", id: "acme" },
    domain: "acme",
    data: { ref: "c1", topicIds: ["release-procedure-and-deploy"] },
  };
  const done = {
    id: "d1",
    source: "activity",
    ts: 5,
    verb: "curate-done",
    actor: { kind: "hub-curator" },
    target: { kind: "kb-entry", id: "kb-acme-x1", domain: "acme" },
    domain: "acme",
    data: { ref: "release-procedure-and-deploy", topicIds: ["release-procedure-and-deploy"], outcome: "merge", sectionTitle: "Deploys" },
  };
  const render = async (rows: unknown[]) => {
    const { EntryLookupContext } = await import("./entry-title.tsx");
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(
        <EntryLookupContext.Provider value={{ title: async () => "Release guide", href: (id) => `#/kb/entry?id=${id}` }}>
          <ActivityHistoryView status="ready" rows={rows as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />
        </EntryLookupContext.Provider>,
      ),
    );
  };
  it("a promote row shows the topic and where the curator put it, linking the entry; both rows stay separate", async () => {
    await render([done, promote, { ...promote, id: "p2", ts: 3, data: { ref: "c0", topicIds: ["other-topic"] } }]);
    const lines = [...document.querySelectorAll('[data-testid="activity-row-bottom"]')].map(
      (n) => n.querySelector("[data-testid=activity-memory-target]")!.textContent,
    );
    assert.deepEqual(lines, [
      "merged into Release guide · Deploys",
      "Release procedure and deploy · merged into Release guide · Deploys",
      "Other topic · waiting for the curator",
    ]);
    assert.equal(document.querySelector('[data-testid="activity-open-entry"]')!.getAttribute("href"), "#/kb/entry?id=kb-acme-x1");
  });
});

describe("memory-promote rows", () => {
  it("a work record reads '<work title> · work record' with no curator text, while a promote with a decision shows the entry", async () => {
    const base = { source: "activity", ts: 1, verb: "memory-promote", actor: { kind: "wolf", wolf: "alpha" }, domain: "acme" };
    const rows = [
      { ...base, id: "w", data: { kind: "work", workItem: "work-acme-Q1", ref: "c" } },
      { ...base, id: "t", data: { ref: "c2", topicIds: ["topic-a"] } },
    ];
    const { DecisionsContext } = await import("./entry-title.tsx");
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root!.render(
        <DecisionsContext.Provider value={[{ from: "alpha", denTopicId: "topic-a", outcome: "create", entryId: "kb-acme-x", title: "Fresh entry" } as never]}>
          <ActivityHistoryView status="ready" rows={rows as never} onMore={() => {}} onRetry={() => {}} graphHref={(n) => `#${n}`} />
        </DecisionsContext.Provider>,
      ),
    );
    const [work, topic] = [...document.querySelectorAll('[data-testid="activity-memory-target"]')].map((e) => e.textContent);
    assert.equal(work, "work-acme-Q1 · work record");
    assert.equal(topic, "Topic a · new entry Fresh entry");
  });
});
