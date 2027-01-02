import { button, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { act } from "react";
import { V1ClientError } from "@wolfpack/client";

const { InstructionsPanel } = await import("./instructions.tsx");
afterEach(unmountView);

const meta = (name: string, revision: number, t: string, by = "owner") => ({
  name,
  revision,
  text: t,
  updatedAt: "2026-12-08",
  updatedBy: by,
  deleted: false,
  bytes: t.length,
});

/** A fake hub holding one instructions doc and a `git` standard. `staleOnce` makes the next PUT answer 409 after another device wrote r3. */
function fakeApi(opts: { owner?: boolean; putFails?: { code: "conflict" | "engine_error"; status: number } } = {}) {
  const s = {
    doc: meta("instructions", 2, "rules v2"),
    rules: null as ReturnType<typeof meta> | null,
    standards: [meta("git", 1, "git rules")],
    puts: [] as { name: string; text: string; basedOnRevision: number }[],
    deletes: [] as unknown[],
    lists: 0,
  };
  const api = {
    workspaces: {
      get: async () => ({ id: "wolfpack", name: "wolfpack", instructionsSource: "hub", shape: null }),
      instructionsList: async () => {
        s.lists++;
        return { instructions: s.doc, standards: s.rules ? [...s.standards, s.rules] : s.standards };
      },
      instructionsGet: async (a: { path: { name: string } }) => (a.path.name === "rules" ? s.rules : s.doc),
      instructionsRevisions: async () => ({ items: [meta("instructions", 1, "rules v1"), s.doc], next: null }),
      instructionsPut: async (a: { path: { name: string }; body: { text: string; basedOnRevision: number } }) => {
        if (opts.owner === false) throw new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
        if (opts.putFails) throw new V1ClientError(opts.putFails.code, "boom", undefined, undefined, opts.putFails.status);
        s.puts.push({ name: a.path.name, ...a.body });
        const rules = a.path.name === "rules";
        if (a.body.basedOnRevision !== ((rules ? s.rules : s.doc)?.revision ?? 0)) throw new V1ClientError("conflict", "stale", undefined, undefined, 409);
        const next = meta(a.path.name, a.body.basedOnRevision + 1, a.body.text);
        if (rules) s.rules = next;
        else s.doc = next;
        return { revision: next.revision };
      },
      instructionsDelete: async (a: unknown) => {
        s.deletes.push(a);
        return { revision: 2 };
      },
      update: async () => ({}),
    },
  };
  return { api, s };
}

const type = async (el: HTMLTextAreaElement | HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new (el.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("input", { bubbles: true }));
    await tick(0, { settle: false });
  });
};
const click = async (b: HTMLButtonElement | undefined, host?: Element) => {
  assert.ok(b, `button missing: ${host ? text(host).slice(0, 300) : ""}`);
  await act(async () => {
    b.click();
    await tick();
  });
};

const editor = (host: Element, name: string) => host.querySelector(`[role="group"][aria-label="${name}"]`) as HTMLElement;
const box = (host: Element, name = "Instructions") => editor(host, name).querySelector("textarea") as HTMLTextAreaElement;
const save = (host: Element, name = "Instructions") => button(editor(host, name), /^save$/i);

describe("workspace rules editor (work-wolfpack-QezgbNu)", () => {
  it("sits above the instructions, starts empty, and a stale save shows what the hub holds", async () => {
    const f = fakeApi();
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    assert.ok(m.host.querySelector("textarea") === box(m.host, "Workspace rules"));
    assert.match(text(editor(m.host, "Workspace rules")), /Added to the project's own rules\. Every wolf working here follows them\./);
    assert.match(text(editor(m.host, "Workspace rules")), /No workspace rules yet/);
    await type(box(m.host, "Workspace rules"), "mine");
    f.s.rules = meta("rules", 1, "theirs", "alice");
    await click(save(m.host, "Workspace rules"));
    assert.match(text(editor(m.host, "Workspace rules")), /Changed elsewhere[\s\S]*theirs/);
    await click(button(m.host, /overwrite with mine/i));
    assert.deepEqual(f.s.puts[1], { name: "rules", text: "mine", basedOnRevision: 1 });
  });

  it("keeps the revision an edit started from when a newer one arrives, so Save does not replace it", async () => {
    const f = fakeApi();
    f.s.rules = meta("rules", 1, "first");
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    await type(box(m.host, "Workspace rules"), "mine");
    f.s.rules = meta("rules", 2, "theirs", "alice");
    await act(async () => {
      m.hub.emit("workspace.instructions", "workspace.instructions-changed", { data: { workspace: "wolfpack" } });
      await tick(350);
    });
    assert.equal(box(m.host, "Workspace rules").value, "mine");
    await click(save(m.host, "Workspace rules"));
    assert.deepEqual(f.s.puts, [{ name: "rules", text: "mine", basedOnRevision: 1 }]);
    assert.match(text(editor(m.host, "Workspace rules")), /Changed elsewhere[\s\S]*theirs/);
  });

  it("does not list the rules as a standard, and refuses a standard of that name", async () => {
    const f = fakeApi();
    f.s.rules = meta("rules", 1, "one change each");
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    assert.equal(button(m.host, /^delete rules$/i), undefined);
    await type(m.host.querySelector('input[aria-label="Standard name"]')!, "rules");
    assert.equal(button(m.host, /add standard/i)!.disabled, true);
  });
});

describe("workspace instructions editor (work-wolfpack-orDZqda)", () => {
  it("a stale save shows what the hub holds, and Overwrite writes again on the new revision", async () => {
    const f = fakeApi();
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    const area = box(m.host);
    assert.equal(area.value, "rules v2");
    await type(area, "my edit");
    f.s.doc = meta("instructions", 3, "their edit", "alice"); // another device saved first
    await click(save(m.host));
    assert.deepEqual(f.s.puts, [{ name: "instructions", text: "my edit", basedOnRevision: 2 }]);
    assert.match(text(m.host), /Changed elsewhere/);
    assert.match(text(m.host), /their edit/);
    await click(button(m.host, /overwrite with mine/i));
    assert.deepEqual(f.s.puts[1], { name: "instructions", text: "my edit", basedOnRevision: 3 });
    assert.equal(f.s.doc.text, "my edit");
    assert.doesNotMatch(text(m.host), /Changed elsewhere/);
  });

  it("blocks Save over 64 KB and rejects a capitalised standard name", async () => {
    const f = fakeApi();
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    await type(box(m.host), "é".repeat(32769));
    assert.equal(save(m.host)!.disabled, true);
    assert.match(text(m.host), /too long to save/);
    await type(m.host.querySelector('input[aria-label="Standard name"]')!, "Testing");
    assert.equal(button(m.host, /add standard/i)!.disabled, true);
    assert.match(text(m.host), /lower-case/);
  });

  it("a refused write (not the owner) makes the panel read-only", async () => {
    const f = fakeApi({ owner: false });
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    await type(box(m.host), "edit");
    await click(save(m.host));
    assert.match(text(m.host), /Only the owner/);
    assert.equal(save(m.host)!.disabled, true);
    assert.equal(button(m.host, /add standard/i)!.disabled, true);
  });

  it("a failed Add standard that is not a refusal shows an inline error and leaves the panel editable", async () => {
    for (const putFails of [
      { code: "conflict", status: 409 },
      { code: "engine_error", status: 500 },
    ] as const) {
      const f = fakeApi({ putFails });
      const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
      await type(m.host.querySelector('input[aria-label="Standard name"]')!, "newstd");
      await act(async () => {
        const form = m.host.querySelector("form")!;
        form.dispatchEvent(new (form.ownerDocument.defaultView as unknown as { Event: typeof Event }).Event("submit", { bubbles: true, cancelable: true }));
        await tick();
      });
      assert.match(text(m.host), /boom/);
      assert.doesNotMatch(text(m.host), /Only the owner/);
      await type(box(m.host), "edit");
      assert.equal(save(m.host)!.disabled, false);
      await unmountView();
    }
  });

  it("deleting a standard sends its revision, and an instructions-changed event re-reads the manifest", async () => {
    const f = fakeApi();
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    await click(button(m.host, /^delete git$/i));
    await click(button(m.host, /^confirm delete git$/i));
    assert.deepEqual(f.s.deletes, [{ path: { id: "wolfpack", name: "git" }, query: { basedOnRevision: 1 } }]);
    const before = f.s.lists;
    f.s.doc = meta("instructions", 3, "from elsewhere");
    await act(async () => {
      m.hub.emit("workspace.instructions", "workspace.instructions-changed", { data: { workspace: "wolfpack" } });
      await tick(350);
    });
    assert.ok(f.s.lists > before);
    assert.equal(box(m.host).value, "from elsewhere");
  });

  it("lists past revisions and shows the text of one", async () => {
    const f = fakeApi();
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    await click(button(editor(m.host, "Instructions"), /^history$/i), m.host);
    await click(button(m.host, /^view$/i));
    assert.match(m.host.querySelector('[aria-label="Text of r1"]')!.textContent ?? "", /rules v1/);
  });
});
