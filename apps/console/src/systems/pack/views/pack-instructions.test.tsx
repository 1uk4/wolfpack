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
        return { instructions: s.doc, standards: s.standards };
      },
      instructionsGet: async () => s.doc,
      instructionsRevisions: async () => ({ items: [meta("instructions", 1, "rules v1"), s.doc], next: null }),
      instructionsPut: async (a: { path: { name: string }; body: { text: string; basedOnRevision: number } }) => {
        if (opts.owner === false) throw new V1ClientError("forbidden", "owner only", undefined, undefined, 403);
        if (opts.putFails) throw new V1ClientError(opts.putFails.code, "boom", undefined, undefined, opts.putFails.status);
        s.puts.push({ name: a.path.name, ...a.body });
        if (a.body.basedOnRevision !== s.doc.revision) throw new V1ClientError("conflict", "stale", undefined, undefined, 409);
        s.doc = meta("instructions", s.doc.revision + 1, a.body.text);
        return { revision: s.doc.revision };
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

describe("workspace instructions editor (work-wolfpack-orDZqda)", () => {
  it("a stale save shows what the hub holds, and Overwrite writes again on the new revision", async () => {
    const f = fakeApi();
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    const area = m.host.querySelector("textarea") as HTMLTextAreaElement;
    assert.equal(area.value, "rules v2");
    await type(area, "my edit");
    f.s.doc = meta("instructions", 3, "their edit", "alice"); // another device saved first
    await click(button(m.host, /^save$/i));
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
    await type(m.host.querySelector("textarea")!, "é".repeat(32769));
    assert.equal(button(m.host, /^save$/i)!.disabled, true);
    assert.match(text(m.host), /too long to save/);
    await type(m.host.querySelector('input[aria-label="Standard name"]')!, "Testing");
    assert.equal(button(m.host, /add standard/i)!.disabled, true);
    assert.match(text(m.host), /lower-case/);
  });

  it("a refused write (not the owner) makes the panel read-only", async () => {
    const f = fakeApi({ owner: false });
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    await type(m.host.querySelector("textarea")!, "edit");
    await click(button(m.host, /^save$/i));
    assert.match(text(m.host), /Only the owner/);
    assert.equal(button(m.host, /^save$/i)!.disabled, true);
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
      await type(m.host.querySelector("textarea")!, "edit");
      assert.equal(button(m.host, /^save$/i)!.disabled, false);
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
    assert.equal((m.host.querySelector("textarea") as HTMLTextAreaElement).value, "from elsewhere");
  });

  it("lists past revisions and shows the text of one", async () => {
    const f = fakeApi();
    const m = await mountView(<InstructionsPanel workspace="wolfpack" />, { hash: "#/pack?section=domains", api: f.api });
    await click(button(m.host, /^history$/i), m.host);
    await click(button(m.host, /^view$/i));
    assert.match(m.host.querySelector('[aria-label="Text of r1"]')!.textContent ?? "", /rules v1/);
  });
});
