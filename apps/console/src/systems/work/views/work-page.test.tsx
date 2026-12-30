import { button, createConnectionStore, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { WorkPage } = await import("./index.tsx");
const work = (await import("../index.ts")).default;
const knowledge = (await import("../../knowledge/index.ts")).default;
const { SystemsProvider } = await import("../../../shared/shell/systems-context.tsx");

afterEach(unmountView);

const ID = "work-alpha-Feat001";
const row = (o: { id: string; title: string; kind: string; stage: string } & Record<string, unknown>) => ({ dependsOn: [] as string[], domain: "alpha", ...o });
const ITEMS = () => [
  row({ id: "work-alpha-Init001", title: "Launch", kind: "initiative", stage: "plan" }),
  row({ id: ID, title: "Ship the console", kind: "feature", stage: "in_build", partOf: "work-alpha-Init001", assignee: "wolf1", created: "2026-12-01" }),
  row({ id: "work-alpha-Task001", title: "Write tests", kind: "task", stage: "in_build", partOf: ID, assignee: "wolf1" }),
  row({ id: "work-alpha-Loose01", title: "Stray idea", kind: "idea", stage: "idea" }),
];
const pending = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  workId: ID,
  kind: "archive",
  requestedBy: { wolf: "wolf1" },
  requestedAt: "2026-12-02T10:00:00.000Z",
  preview: null,
  target: null,
  status: "pending",
  ...extra,
});

/** A fake `/v1` client. Tests change `state` to simulate the hub changing, and read `calls` for what the console sent. */
function fakeApi() {
  const calls = {
    update: [] as unknown[],
    opts: [] as unknown[],
    holds: [] as unknown[],
    getCount: 0,
    approve: [] as string[],
    reject: [] as unknown[],
    preview: [] as unknown[],
    confirm: [] as unknown[],
    listed: 0,
    starts: [] as unknown[],
  };
  const state = {
    items: ITEMS(),
    requests: [pending("r1")],
    graduation: { state: "none" } as Record<string, unknown>,
    stage: "in_build",
    noEtag: false,
    approveError: null as Error | null,
    updateError: null as Error | null,
    recordError: null as Error | null,
    previewExtra: {} as Record<string, unknown>,
    paged: false,
    updateGate: null as Promise<void> | null,
    approveGate: null as Promise<void> | null,
    gate: null as Promise<void> | null,
    listCalls: [] as unknown[],
  };
  const api = {
    workspaces: { list: async () => ({ items: [{ id: "alpha", name: "alpha", label: "Alpha" }], next: null }) },
    threads: { list: async () => ({ items: [], next: null }) },
    wolves: {
      list: async () => ({
        items: [
          { id: "wolf1", name: "wolf1", status: "online" },
          { id: "wolf2", name: "wolf2", status: "online" },
        ],
        next: null,
      }),
    },
    work: {
      list: async (a?: { query?: { partOf?: string; ids?: string } }) => {
        calls.listed++;
        const q = (a?.query ?? {}) as { partOf?: string; ids?: string; cursor?: string };
        state.listCalls.push(q);
        if (state.gate) await state.gate;
        if (state.paged && !q.partOf && !q.ids) {
          const at = Number(q.cursor ?? 0);
          return { items: [state.items[at]], next: at + 1 < state.items.length ? String(at + 1) : null };
        }
        const items = q.partOf
          ? state.items.filter((i) => (i as { partOf?: string }).partOf === q.partOf)
          : q.ids
            ? state.items.filter((i) => q.ids!.split(",").includes(i.id))
            : state.items;
        return { items, next: null };
      },
      get: async () => {
        calls.getCount++;
        return {
          item: { ...state.items[1], stage: state.stage, successCriteria: "It ships." },
          body: "## Plan\nDo the thing.",
          etag: state.noEtag ? undefined : `1.${calls.getCount}`,
        };
      },
      getRecord: async () =>
        state.recordError
          ? Promise.reject(state.recordError)
          : { id: ID, title: "Ship the console", kind: "feature", stage: state.stage, plan: "", record: "- decided on hashes", log: [] },
      update: async (a: unknown, o?: unknown) => {
        calls.update.push(a);
        calls.opts.push(o);
        if (state.updateGate) await state.updateGate;
        if (state.updateError) throw state.updateError;
        return { item: state.items[1] };
      },
      hold: async (_a: unknown, o?: unknown) => {
        calls.starts.push(o);
        return { item: state.items[1] };
      },
      unhold: async (_a: unknown, o?: unknown) => {
        calls.holds.push(o);
        return { item: state.items[1] };
      },
      listRequests: async () => ({ requests: state.requests }),
      approveRequest: async (a: { path: { rid: string } }) => {
        calls.approve.push(a.path.rid);
        if (state.approveGate) await state.approveGate;
        if (state.approveError) throw state.approveError;
        return { request: pending(a.path.rid, { status: "approved" }) };
      },
      rejectRequest: async (a: unknown) => {
        calls.reject.push(a);
        return { request: pending("r1", { status: "rejected" }) };
      },
      graduationStatus: async () => state.graduation,
      previewGraduation: async (a: unknown) => {
        calls.preview.push(a);
        state.graduation = {
          state: "preview_ready",
          preview: {
            itemId: ID,
            kind: "feature",
            title: "Ship the console",
            domain: "alpha",
            contributions: [{ id: "c1", title: "Console on the SDK", summary: "What changed", body: "", initiative: false }],
            foldedObservations: 0,
            warnings: [],
            archive: [{ id: ID, title: "Ship the console" }],
            token: "tok-1",
            createdAt: "2026-12-03T10:00:00.000Z",
            readiness: { ready: true },
            ...state.previewExtra,
          },
        };
        return { jobId: "j1" };
      },
      confirmGraduation: async (a: unknown) => {
        calls.confirm.push(a);
        state.graduation = {
          state: "graduated",
          jobId: "j1",
          result: { graduated: true, entries: ["c1"], archived: [ID], lateFolded: 0, unbound: 0, closedThreads: [] },
        };
        return state.graduation;
      },
    },
  };
  return { api, calls, state };
}

const trigger = (host: Element, which: "wolf" | "stage" | "actions") => host.querySelector(`button[data-testid="work-${which}-trigger"]`) as HTMLButtonElement;
/** Opens a dropdown (Enter on the trigger; the menu is portalled to the body, outside the pane). */
const openMenu = async (host: Element, which: "wolf" | "stage" | "actions") =>
  act(async () => {
    const e = new window.Event("keydown", { bubbles: true, cancelable: true });
    Object.assign(e, { key: "Enter" });
    trigger(host, which).dispatchEvent(e);
    await tick();
  });
/** Opens a dropdown and clicks the menu item whose text matches. */
async function choose(host: Element, which: "wolf" | "stage" | "actions", item: RegExp): Promise<void> {
  if (!document.body.querySelector('[role="menu"]')) await openMenu(host, which);
  const el = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find((e) => item.test(e.textContent ?? "")) as HTMLElement;
  assert.ok(el, `menu item ${item}`);
  await act(async () => {
    el.click();
    await tick();
  });
}
const click = async (host: Element, re: RegExp) => {
  await act(async () => {
    button(host, re)!.click();
    await tick();
  });
};

describe("Work detail on a fake SDK client", () => {
  it("shows the header chips, the working document, the Record, the children and the criteria", async () => {
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: fakeApi().api });
    const t = text(m.host);
    assert.match(t, /Ship the console/);
    assert.match(t, /in build/);
    assert.match(t, /wolf1/);
    assert.match(t, /Do the thing/);
    assert.match(t, /decided on hashes/);
    assert.match(t, /It ships\./);
    assert.match(t, /Write tests/);
    assert.ok([...m.host.querySelectorAll("a")].some((a) => a.getAttribute("href") === "#/work?id=work-alpha-Init001"));
  });

  it("renders the working document as markdown, not raw text (WK-06.14)", async () => {
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: fakeApi().api });
    const h = [...m.host.querySelectorAll("h1,h2,h3,h4")].find((e) => e.textContent === "Plan");
    assert.equal(h?.tagName, "H2");
    assert.doesNotMatch(text(m.host), /## Plan/);
  });

  it("lists the knowledge entries the Record mentions, each linking to its entry page, and shows no Knowledge section when none is mentioned", async () => {
    const f = fakeApi();
    const withKnowledge = (hidden: string[] = []) => (
      <SystemsProvider systems={[work, knowledge] as never} hidden={hidden as never}>
        <WorkPage />
      </SystemsProvider>
    );
    const plain = await mountView(withKnowledge(), { hash: `#/work?id=${ID}`, api: f.api });
    assert.ok(plain.host.querySelector('section[aria-label="Knowledge"]') === null);
    unmountView();
    f.api.work.getRecord = async () => ({
      id: ID,
      title: "Ship the console",
      kind: "feature",
      stage: "in_build",
      plan: "",
      record: "- see kb-alpha-Entry01 and kb-alpha-Entry01 again",
      log: [],
    });
    const m = await mountView(withKnowledge(), { hash: `#/work?id=${ID}`, api: f.api });
    const links = [...m.host.querySelectorAll('section[aria-label="Knowledge"] a')].map((a) => a.getAttribute("href"));
    assert.deepEqual(links, ["#/kb/entry?id=kb-alpha-Entry01"]);
    unmountView();
    const off = await mountView(withKnowledge(["knowledge"]), { hash: `#/work?id=${ID}`, api: f.api });
    assert.ok(off.host.querySelector('section[aria-label="Knowledge"]') === null);
  });

  it("has no Actions section; three dropdowns sit in the top row (Wolf first), and the Actions menu offers start, release and move but no reassign", async () => {
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: fakeApi().api });
    assert.ok(m.host.querySelector('section[aria-label="Actions"]') === null);
    assert.ok(m.host.querySelector("select") === null);
    const row = trigger(m.host, "stage").parentElement!.parentElement!.parentElement!;
    assert.ok(row.contains(trigger(m.host, "actions")));
    assert.ok(row.textContent!.includes("All work"));
    assert.ok(trigger(m.host, "wolf").compareDocumentPosition(trigger(m.host, "stage")) & 4, "Wolf comes before Stage");
    await openMenu(m.host, "actions");
    const items = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].map((e) => e.textContent);
    for (const re of [/start \(hold\)/i, /^release$/i, /move to/i])
      assert.ok(
        items.some((t) => re.test(t ?? "")),
        String(re),
      );
    assert.equal(
      items.some((t) => /reassign/i.test(t ?? "")),
      false,
    );
  });

  it("the Wolf dropdown shows the assignee, lists every wolf with the current one checked, and picking one sends the assignee", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.match(trigger(m.host, "wolf").textContent ?? "", /wolf1/);
    await openMenu(m.host, "wolf");
    const radios = [...document.body.querySelectorAll('[role="menuitemradio"]')];
    assert.deepEqual(
      radios.map((e) => [e.textContent, e.getAttribute("aria-checked")]),
      [
        ["wolf1", "true"],
        ["wolf2", "false"],
      ],
    );
    await act(async () => {
      (radios[1] as HTMLElement).click();
      await tick();
    });
    assert.deepEqual(f.calls.update, [{ path: { id: ID }, body: { assignee: "wolf2" } }]);
  });

  it("while a stage change is in flight the Stage trigger spins, shows the new stage and is busy; both go when the hub answers", async () => {
    const f = fakeApi();
    let release!: () => void;
    f.state.updateGate = new Promise<void>((r) => {
      release = r;
    });
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.ok(m.host.querySelector('[data-testid="work-stage-spinner"]') === null);
    await choose(m.host, "stage", /shipped/);
    assert.equal(trigger(m.host, "stage").getAttribute("aria-busy"), "true");
    assert.equal(trigger(m.host, "stage").disabled, true);
    assert.ok(m.host.querySelector('[data-testid="work-stage-spinner"]'));
    assert.match(trigger(m.host, "stage").textContent ?? "", /shipped/);
    release();
    await act(async () => {
      await tick();
    });
    assert.equal(trigger(m.host, "stage").getAttribute("aria-busy"), null);
    assert.ok(m.host.querySelector('[data-testid="work-stage-spinner"]') === null);
  });

  it("a stage change sends one patch with the stage", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    await choose(m.host, "stage", /shipped/);
    assert.deepEqual(f.calls.update, [{ path: { id: ID }, body: { stage: "shipped" } }]);
    assert.match(text(m.host), /Moved to shipped/);
  });

  it("a stage change sends the loaded etag as If-Match, and a stale one says so and reloads", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    f.state.updateError = new V1ClientError("precondition_failed", "stale", undefined, undefined, 412);
    await choose(m.host, "stage", /shipped/);
    assert.deepEqual(f.calls.opts, [{ ifMatch: "1.1" }]);
    assert.match(text(m.host), /Changed elsewhere; reloaded\./);
    assert.equal(f.calls.getCount, 2);
    await choose(m.host, "actions", /^release$/i);
    assert.deepEqual(f.calls.holds, [{ ifMatch: "1.2" }]);
  });

  it("reassign, move and start each send the loaded etag as If-Match", async () => {
    const f = fakeApi();
    f.state.items = [...ITEMS().slice(0, 2), row({ id: "work-alpha-Init002", title: "Second initiative", kind: "initiative", stage: "plan" })];
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    await choose(m.host, "wolf", /^wolf2$/);
    await choose(m.host, "actions", /move to/i);
    await choose(m.host, "actions", /Second initiative/);
    await choose(m.host, "actions", /start \(hold\)/i);
    assert.equal(f.calls.opts.length, 2);
    for (const o of [...f.calls.opts, ...f.calls.starts]) assert.match((o as { ifMatch: string }).ifMatch, /^1\.\d+$/);
    assert.equal(f.calls.starts.length, 1);
  });

  it("a page without an etag turns every write off and says to reload", async () => {
    const f = fakeApi();
    f.state.noEtag = true;
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    for (const w of ["stage", "actions"] as const) {
      assert.equal(trigger(m.host, w).disabled, true);
      assert.match(trigger(m.host, w).getAttribute("title") ?? "", /Reload to edit/);
    }
  });

  it("a conflict on a write shows the hub's message, not the stale-page text", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    f.state.updateError = new V1ClientError("conflict", "item is on hold by wolf2", undefined, undefined, 409);
    await choose(m.host, "stage", /shipped/);
    assert.match(text(m.host), /item is on hold by wolf2/);
    assert.doesNotMatch(text(m.host), /Changed elsewhere/);
  });

  it("a Record that cannot be read shows the error inline, while no Record yet is just empty", async () => {
    const f = fakeApi();
    f.state.recordError = new V1ClientError("server_error", "disk full", undefined, undefined, 500);
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.match(text(m.host), /The Record could not be read: disk full/);
    unmountView();
    f.state.recordError = new V1ClientError("not_found", "none", undefined, undefined, 404);
    const again = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.match(text(again.host), /The Record is empty/);
    assert.doesNotMatch(text(again.host), /could not be read/);
  });

  it("move targets follow the pages, so a target on a later page is offered", async () => {
    const f = fakeApi();
    f.state.items = [...ITEMS().slice(0, 2), row({ id: "work-alpha-Init002", title: "Second initiative", kind: "initiative", stage: "plan" })];
    f.state.paged = true;
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    await choose(m.host, "actions", /move to/i);
    assert.match(document.body.querySelector('[role="menu"]')?.textContent ?? "", /Second initiative/);
  });

  it("a stage change made elsewhere shows after a work.* event, with no reload", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.match(text(m.host), /in build/);
    f.state.stage = "shipped";
    await act(async () => {
      m.hub.emit("work.items", "work.stage-changed");
      await tick(350);
    });
    assert.match(text(m.host), /shipped/);
  });

  it("graduation: preview first, then confirm sends the preview's token", async () => {
    const f = fakeApi();
    f.state.stage = "shipped";
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.equal(button(m.host, /confirm graduation/i), undefined);
    await click(m.host, /preview graduation/i);
    assert.match(text(m.host), /Console on the SDK/);
    await click(m.host, /confirm graduation/i);
    assert.deepEqual(f.calls.confirm, [{ path: { id: ID }, body: { token: "tok-1" } }]);
    assert.match(text(m.host), /Graduated: 1 KB entry/);
  });

  it("the preview shows the tidied Record that graduation will carry and what the tidy cost, before Confirm", async () => {
    const f = fakeApi();
    f.state.stage = "shipped";
    f.state.previewExtra = {
      record: { before: "- a\n- a\n- b", after: "- a\n- b", status: "tidied" },
      cost: { tidyUsd: 0.01, totalUsd: 0.03, capUsd: 1, tokens: { tidy: 120, total: 370 } },
    };
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    await click(m.host, /preview graduation/i);
    assert.equal(m.host.querySelector('[aria-label="Tidied Record"]')!.textContent, "Record to carry (tidied)Tidy removed 1 line.- a\n- b");
    assert.equal(
      m.host.querySelector('[aria-label="Preview cost"]')!.textContent,
      "Tidy cost $0.01 (already spent; 120 tokens). Model cost so far $0.03 of cap $1.00 (370 tokens in all).",
    );
    assert.equal(button(m.host, /confirm graduation/i)!.disabled, false);
  });

  it("a tidied Record can be compared with the Record as written, which is only offered when the tidy changed it", async () => {
    const f = fakeApi();
    f.state.stage = "shipped";
    f.state.previewExtra = { record: { before: "- a\n- a\n- b", after: "- a\n- b", status: "tidied" } };
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    await click(m.host, /preview graduation/i);
    assert.equal(m.host.querySelector('[aria-label="Record before the tidy"] pre')!.textContent, "- a\n- a\n- b");
    unmountView();
    f.state.graduation = { state: "none" };
    f.state.previewExtra = { record: { before: "- a", after: "- a", status: "unchanged" } };
    const same = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    await click(same.host, /preview graduation/i);
    assert.ok(same.host.querySelector('[aria-label="Record before the tidy"]') === null);
  });

  it("a preview from an older hub, with no token counts, shows the cost in dollars only", async () => {
    const f = fakeApi();
    f.state.stage = "shipped";
    f.state.previewExtra = { cost: { tidyUsd: 0.01, totalUsd: 0.03, capUsd: 1 } };
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    await click(m.host, /preview graduation/i);
    assert.equal(m.host.querySelector('[aria-label="Preview cost"]')!.textContent, "Tidy cost $0.01 (already spent). Model cost so far $0.03 of cap $1.00.");
  });

  it("a Record the tidy skipped says why and carries the original", async () => {
    const f = fakeApi();
    f.state.stage = "shipped";
    f.state.previewExtra = { record: { before: "- a", after: "- a", status: "skipped", reason: "over the cap" } };
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    await click(m.host, /preview graduation/i);
    assert.match(text(m.host), /Tidy skipped: over the cap/);
    assert.match(text(m.host), /Record to carry \(as written\)/);
  });

  it("a graduation job that ends shows after a work.graduation-updated event, with no polling", async () => {
    const f = fakeApi();
    f.state.graduation = { state: "running", kind: "preview", jobId: "j1" };
    let reads = 0;
    const was = f.api.work.graduationStatus;
    f.api.work.graduationStatus = async () => {
      reads++;
      return was();
    };
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.match(text(m.host), /Building the preview/);
    const before = reads;
    await act(async () => {
      await tick(2500);
    });
    assert.equal(reads, before, "no timer re-reads the status while the job runs");
    f.state.graduation = { state: "error", kind: "preview", jobId: "j1", message: "model down" };
    await act(async () => {
      m.hub.emit("work.items", "work.graduation-updated", { itemId: ID, status: "error" });
      await tick(350);
    });
    assert.match(text(m.host), /The last preview failed: model down/);
  });

  it("the item header shows the Graduate button only when every task has shipped", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.ok(m.host.querySelector('[data-testid="work-detail-graduate"]') === null);
    unmountView();
    f.state.items = ITEMS().map((i) => (i.id === "work-alpha-Task001" ? { ...i, stage: "shipped" } : i));
    const m2 = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.match(m2.host.querySelector('[data-testid="work-detail-graduate"]')?.textContent ?? "", /Graduate/);
  });

  it("a stored preview shows when it expires, and a confirm that filed a request says so", async () => {
    const f = fakeApi();
    f.state.stage = "shipped";
    const was = f.api.work.previewGraduation;
    f.api.work.previewGraduation = async (a: unknown) => {
      const r = await was(a);
      (f.state.graduation as Record<string, unknown>).expiresAt = new Date(Date.now() + 5 * 3_600_000 + 30_000).toISOString();
      return r;
    };
    f.api.work.confirmGraduation = async () => {
      f.state.graduation = { state: "graduated", jobId: "j1", result: { graduated: false, requestId: "req-9", status: "filed" } };
      return f.state.graduation as never;
    };
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    await click(m.host, /preview graduation/i);
    assert.match(text(m.host), /Preview expires in 5 h/);
    await click(m.host, /confirm graduation/i);
    assert.match(text(m.host), /Request filed \(req-9\)/);
  });

  it("useGraduateDirect posts via and the set, then refreshes the graduation status", async () => {
    const f = fakeApi();
    const sent: unknown[] = [];
    (f.api.work as Record<string, unknown>).graduateDirect = async (a: unknown) => {
      sent.push(a);
      f.state.graduation = {
        state: "graduated",
        jobId: "j2",
        result: { graduated: true, entries: ["c1"], archived: [ID], lateFolded: 0, unbound: 0, closedThreads: [] },
      };
      return { itemId: ID, domain: "alpha", sent: 1, archived: 1, via: "work", approvedBy: { actor: "owner", device: "d1", at: "2026-12-04T10:00:00.000Z" } };
    };
    const { useGraduateDirect, useGraduation } = await import("../api/index.ts");
    const contributions = [{ id: "c1", title: "T", summary: "S", body: "B", initiative: false }];
    function Probe() {
      const g = useGraduation(ID);
      const d = useGraduateDirect();
      return (
        <div>
          <span>{`state:${(g.data as { state?: string } | undefined)?.state ?? "?"}`}</span>
          <button
            onClick={() => {
              void d.run({ id: ID, via: "work", contributions } as never);
            }}
          >
            go
          </button>
        </div>
      );
    }
    const m = await mountView(<Probe />, { hash: "#/", api: f.api });
    assert.match(text(m.host), /state:none/);
    await click(m.host, /^go$/);
    assert.deepEqual(sent, [{ path: { id: ID }, body: { via: "work", contributions } }]);
    assert.match(text(m.host), /state:graduated/);
  });

  it("disables every write while the hub is down", async () => {
    const connection = createConnectionStore();
    connection.report("fail");
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: fakeApi().api, connection });
    assert.equal(trigger(m.host, "actions").disabled, true);
    assert.match(trigger(m.host, "actions").title, /Offline/);
    assert.equal(button(m.host, /preview graduation/i)!.disabled, true);
  });
});

describe("Work list loading", () => {
  it("stops paging when the page is left", async () => {
    const f = fakeApi();
    f.state.paged = true;
    let release = (): void => undefined;
    f.state.gate = new Promise<void>((r) => {
      release = r;
    });
    const m = await mountView(<WorkPage />, { hash: "#/work", api: f.api, settle: false });
    await tick(30, { settle: false });
    const before = f.state.listCalls.length;
    unmountView();
    release();
    await tick(60);
    assert.equal(f.state.listCalls.length, before);
  });
});

describe("Work reader panel", () => {
  it("?item=<id> opens the item in a panel over the table, which stays mounted; Close drops only that param", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: `#/work?workspace=alpha&item=${ID}`, api: f.api });
    const panel = m.host.ownerDocument.querySelector('[data-testid="work-reader"]')!;
    assert.match(panel.textContent ?? "", /Ship the console/);
    assert.ok(m.host.querySelector('[data-testid="work-view"]'), "the table is still there under the panel");
    await act(async () => {
      (panel.querySelector('[data-testid="work-reader-close"]') as HTMLElement).click();
      await tick();
    });
    assert.equal((await import("../../../testing/mount-view.tsx")).location.hash, "#/work?workspace=alpha");
  });

  it("the floating chat bar centres left of the open reader, and back on the whole area once it closes", async () => {
    const { usePaneAreaRect } = await import("../../../shared/chat-bar/pane-area.ts");
    const proto = (globalThis as { document: { createElement: (t: string) => object } }).document.createElement("div") as {
      constructor: { prototype: Record<string, unknown> };
    };
    const P = Object.getPrototypeOf(proto) as Record<string, unknown>;
    const was = P.getBoundingClientRect;
    P.getBoundingClientRect = function (this: { getAttribute: (n: string) => string | null }) {
      const t = this.getAttribute("data-testid");
      return t === "pane-host"
        ? { left: 0, width: 1000, top: 0, height: 600 }
        : t === "work-reader"
          ? { left: 600, width: 400, top: 0, height: 600 }
          : { left: 0, width: 0, top: 0, height: 0 };
    };
    const host = document.createElement("div");
    host.setAttribute("data-testid", "pane-host");
    document.body.appendChild(host);
    const { WorkReader } = await import("./reader.tsx");
    const { useState } = await import("react");
    function Probe() {
      const [on, setOn] = useState(true);
      return (
        <>
          <i data-testid="area">{usePaneAreaRect().width}</i>
          <button type="button" data-testid="drop" onClick={() => setOn(false)}>
            drop
          </button>
          {on ? <WorkReader id={ID} /> : null}
        </>
      );
    }
    try {
      const f = fakeApi();
      const m = await mountView(<Probe />, { hash: "#/work", api: f.api });
      await tick(60);
      assert.equal(m.host.querySelector('[data-testid="area"]')!.textContent, "600");
      await act(async () => {
        (m.host.querySelector('[data-testid="drop"]') as HTMLElement).click();
        await tick(60);
      });
      assert.equal(m.host.querySelector('[data-testid="area"]')!.textContent, "1000");
    } finally {
      P.getBoundingClientRect = was;
      host.remove();
    }
  });

  it("a leaf row opens the reader on the same page instead of leaving it", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: "#/work?workspace=alpha", api: f.api });
    await act(async () => {
      (m.host.querySelector('[data-testid="work-toggle-no-initiative"]') as HTMLElement).click();
      await tick();
    });
    await act(async () => {
      (m.host.querySelector('[data-testid="work-row-work-alpha-Loose01"]') as HTMLElement).click();
      await tick();
    });
    assert.equal((await import("../../../testing/mount-view.tsx")).location.hash, "#/work?workspace=alpha&item=work-alpha-Loose01");
  });
});

describe("Work item page task graph", () => {
  it("a feature shows its progress over its tasks; a task has no graph", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.equal(m.host.querySelector('[data-testid="task-graph-progress"]')!.textContent, "0/1 shipped");
    unmountView();
    const t = await mountView(<WorkPage />, { hash: "#/work?id=work-alpha-Task001", api: f.api });
    assert.ok(t.host.querySelector('[data-testid="task-graph-progress"]') === null);
  });
});

describe("Work approvals on a fake SDK client", () => {
  it("names each request by its work item's title, linking to the item", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    await tick();
    const t = m.host.querySelector('[data-testid="request-title"]') as HTMLAnchorElement | null;
    assert.equal(t?.textContent, "Ship the console");
    assert.match(t!.getAttribute("href")!, /work-alpha-Feat001/);
    assert.equal(t!.getAttribute("title"), ID, "the full id stays on hover");
  });

  it("shows who asked as the wolf mark and name, and when as a relative age", async () => {
    const f = fakeApi();
    f.state.requests = [pending("r1", { requestedAt: new Date(Date.now() - 2 * 3600_000).toISOString() })];
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    await tick();
    const by = m.host.querySelector('[data-testid="request-by"]');
    assert.ok(by?.querySelector('[data-testid="orchestrator-icon"]'), "the wolf mark");
    assert.match(text(by!), /wolf1/);
    assert.doesNotMatch(text(m.host), /from wolf1/);
    assert.match(text(m.host), /2 h ago/);
  });

  it("approve sends the request id and the list refreshes", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    assert.equal(m.host.querySelector('[data-kind="archive"]')?.getAttribute("aria-label"), "Archive");
    f.state.requests = [];
    await click(m.host, /^approve$/i);
    assert.deepEqual(f.calls.approve, ["r1"]);
    assert.match(text(m.host), /Nothing is waiting for approval/);
  });

  it("approvals tab: while Approve is in flight it shows a spinner and both buttons are disabled, then they come back", async () => {
    const f = fakeApi();
    let release!: () => void;
    f.state.approveGate = new Promise<void>((r) => {
      release = r;
    });
    f.state.approveError = new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    await click(m.host, /^approve$/i);
    assert.ok(m.host.querySelector('[data-testid="busy-spinner"]'), "a spinner while in flight");
    assert.equal(button(m.host, /approve/i)!.disabled, true);
    assert.equal(button(m.host, /^reject$/i)!.disabled, true);
    await act(async () => {
      release();
      await tick();
    });
    assert.ok(m.host.querySelector('[data-testid="busy-spinner"]') === null);
    assert.equal(button(m.host, /approve/i)!.disabled, false);
    assert.equal(button(m.host, /^reject$/i)!.disabled, false);
  });

  it("on the item page, each pending request carries the same coloured kind badge as the approvals tab", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    const row = m.host.querySelector('[data-testid="pending-approval"]');
    assert.equal(row?.querySelector('[data-kind="archive"]')?.getAttribute("aria-label"), "Archive");
  });

  it("on the item page, Approve sends the request id and the block clears; a refusal leaves the request waiting", async () => {
    const f = fakeApi();
    f.state.approveError = new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
    const m = await mountView(<WorkPage />, { hash: `#/work?id=${ID}`, api: f.api });
    assert.ok(m.host.querySelector('[data-testid="pending-approval"]'));
    await click(m.host, /^approve$/i);
    assert.ok(m.host.querySelector('[data-testid="pending-approval"]'), "a refused approval leaves the request waiting");
    f.state.approveError = null;
    f.state.requests = [];
    await click(m.host, /^approve$/i);
    assert.deepEqual(f.calls.approve, ["r1", "r1"]);
    assert.ok(m.host.querySelector('[data-testid="pending-approval"]') === null);
  });

  it("lists a waiting card on the approvals tab as a link to its thread", async () => {
    const f = fakeApi();
    const api = {
      ...f.api,
      needsYou: {
        list: async () => ({
          items: [
            { key: "card:beta:t9:c1", kind: "card", raisedAt: "2026-12-01T10:00:00Z", headline: "Abandon branch?", wolf: "beta", threadId: "t9", callId: "c1" },
          ],
          counts: { total: 1 },
          stale: [],
          next: null,
        }),
      },
    };
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: api as never });
    await act(async () => {
      await tick();
    });
    const a = [...m.host.querySelectorAll("a")].find((x) => /Abandon branch/.test(text(x)));
    assert.equal(a?.getAttribute("href"), "#/threads?id=t9");
  });

  it("reject asks twice, then sends the reject", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    await click(m.host, /^reject$/i);
    assert.equal(f.calls.reject.length, 0);
    await click(m.host, /confirm reject/i);
    assert.deepEqual(f.calls.reject, [{ path: { rid: "r1" }, body: {} }]);
  });

  it("a non-owner sees the hub's refusal in plain words", async () => {
    const f = fakeApi();
    f.state.approveError = new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    await click(m.host, /^approve$/i);
    assert.match(text(m.host), /owner only/);
  });

  it("a 409 reads as already settled and the list refreshes", async () => {
    const f = fakeApi();
    f.state.approveError = new V1ClientError("conflict", "already decided", undefined, undefined, 409);
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    f.state.requests = [];
    await click(m.host, /^approve$/i);
    assert.match(text(m.host), /Nothing is waiting for approval/);
    assert.match(text(m.host), /Already settled/);
  });

  it("a 409 on a request that is still pending shows the hub's conflict text, not already settled", async () => {
    const f = fakeApi();
    f.state.approveError = new V1ClientError("conflict", "the target moved", undefined, undefined, 409);
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    await click(m.host, /^approve$/i);
    assert.match(text(m.host), /the target moved/);
    assert.doesNotMatch(text(m.host), /Already settled/);
  });

  it("a request event adds a new request without a reload", async () => {
    const f = fakeApi();
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    f.state.requests = [pending("r1"), pending("r2", { kind: "graduate" })];
    await act(async () => {
      m.hub.emit("work.items", "request.created");
      await tick(350);
    });
    assert.equal(m.host.querySelector('[data-kind="graduate"]')?.getAttribute("aria-label"), "Graduate into the KB");
  });

  it("each approval kind shows an icon-only badge labelled for readers, and an unknown kind a neutral one", async () => {
    const f = fakeApi();
    const kinds: Array<[string, string]> = [
      ["graduate", "Graduate into the KB"],
      ["archive", "Archive"],
      ["reassign", "Reassign"],
      ["conflict", "Resolve a conflict"],
      ["mystery", "mystery"],
    ];
    f.state.requests = kinds.map(([k], i) => pending(`r${i}`, { kind: k }));
    const m = await mountView(<WorkPage />, { hash: "#/work?tab=approvals", api: f.api });
    for (const [k, label] of kinds) {
      const b = m.host.querySelector(`[data-kind="${k}"]`);
      assert.equal(b?.getAttribute("role"), "img");
      assert.equal(b?.getAttribute("aria-label"), label);
      assert.equal(b?.getAttribute("title"), label);
      assert.equal(b?.querySelectorAll("svg").length, 1);
      assert.equal(b?.textContent, "");
    }
    assert.doesNotMatch(text(m.host), /Graduate into the KB|Resolve a conflict|Reassign/);
  });
});

describe("Work links", () => {
  it("item(id) builds the hash address other systems link to", () => {
    assert.equal(work.links.item(ID), `#/work?id=${ID}`);
    assert.equal(work.links.list("alpha"), "#/work?workspace=alpha");
    assert.equal(work.links.approvals(), "#/work?tab=approvals");
  });
});
