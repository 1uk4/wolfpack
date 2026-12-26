import { createConnectionStore, fakeHub, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, describe, it } from "node:test";
import { V1ClientError } from "@wolfpack/client";

const { SkillsSection } = await import("./skills.tsx");

afterEach(unmountView);

const Ev = () => (globalThis.window as unknown as { Event: typeof Event }).Event;
const click = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new (Ev())("click", { bubbles: true }));
    await tick();
  });
const type = (el: Element, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new (Ev())("input", { bubbles: true }));
    await tick();
  });
const btn = (host: Element, re: RegExp) => [...host.querySelectorAll("button")].find((b) => re.test(b.textContent ?? "")) as HTMLButtonElement;
const field = (host: Element, label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
const value = (host: Element, label: string) => {
  const el = field(host, label);
  return el.value ?? el.textContent;
};
const fail = (code: string, status: number) => new V1ClientError(code as never, code, undefined, undefined, status);

const TEXT = "---\nname: notes\nallowed-tools: read\ndescription: Keep notes\n---\n\nWrite it down.\n";
const WOLF = "#/settings?page=skills&wolf=alpha";

function fake(over: Record<string, unknown> = {}, pack: Record<string, unknown> = {}) {
  const calls: unknown[][] = [];
  const api = {
    settings: { get: async () => ({}) },
    wolves: {
      list: async () => ({ items: [{ name: "alpha" }], next: null }),
      listSkills: async () => ({
        skills: [{ id: "notes", name: "notes", description: "Keep notes", source: "wolf", etag: "e1" }],
      }),
      getSkill: async () => ({ id: "notes", name: "notes", description: "Keep notes", source: "wolf", etag: "e1", text: TEXT }),
      putSkill: async (...a: unknown[]) => (calls.push(a), { etag: "e2" }),
      deleteSkill: async (...a: unknown[]) => (calls.push(a), { deleted: "notes" }),
      ...over,
    },
    pack: {
      skillsList: async () => ({ skills: [{ name: "review", revision: 3, text: "---\nname: review\ndescription: Review a change\n---\nx" }] }),
      skillsGet: async () => ({ name: "review", revision: 3, text: "---\nname: review\ndescription: Review a change\n---\nx" }),
      skillsPut: async (...a: unknown[]) => (calls.push(a), { revision: 4 }),
      skillsDelete: async (...a: unknown[]) => (calls.push(a), { revision: 4 }),
      ...pack,
    },
  };
  return { api, calls };
}

describe("settings skills", () => {
  it("lists a wolf's skills and marks the pack-wide, overridden and read-only ones", async () => {
    const { api } = fake({
      listSkills: async () => ({
        skills: [
          { id: "notes", name: "notes", description: "Own notes", source: "wolf", etag: "a" },
          { id: "notes", name: "notes", description: "Shared notes", source: "pack", etag: "b", overridden: true },
          { id: "Linked", name: "linked", description: "From a link", source: "wolf", etag: "c", readOnly: true },
        ],
      }),
    });
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    const rows = [...m.host.querySelectorAll("li")].map((li) => li.textContent);
    assert.equal(rows[0], "notesOwn notes");
    assert.equal(rows[1], "notesPack-wideOverridden by this wolf's own skillShared notes");
    assert.equal(rows[2], "linkedRead-onlyFrom a link");
  });

  it("creates a pack-wide skill from the three fields, and refuses a bad name beside the field", async () => {
    const { api, calls } = fake();
    const m = await mountView(<SkillsSection />, { hash: "#/settings?page=skills", api });
    assert.match(text(m.host), /Review a change/);
    await click(btn(m.host, /New skill/));
    await type(field(m.host, "Name"), "Bad Name");
    await type(field(m.host, "Description"), "Sort the inbox");
    await click(btn(m.host, /Create skill/));
    assert.match(text(m.host), /Use a to z/);
    assert.equal(calls.length, 0);
    await type(field(m.host, "Name"), "triage");
    await type(field(m.host, "Instructions"), "Do it.");
    await click(btn(m.host, /Create skill/));
    assert.deepEqual(calls, [
      [{ path: { id: "triage" }, body: { text: "---\nname: triage\ndescription: Sort the inbox\n---\n\nDo it.\n", basedOnRevision: 0 } }],
    ]);
  });

  it("creates a wolf skill with If-None-Match and says when the name is taken", async () => {
    const seen: unknown[] = [];
    const { api } = fake({
      putSkill: async (_i: unknown, o: unknown) => {
        seen.push(o);
        throw fail("conflict", 409);
      },
    });
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    await click(btn(m.host, /New skill/));
    await type(field(m.host, "Name"), "notes");
    await type(field(m.host, "Description"), "d");
    await click(btn(m.host, /Create skill/));
    assert.deepEqual(seen, [{ ifNoneMatch: "*" }]);
    assert.match(text(m.host), /already exists/);
  });

  it("saves an edit with the etag and keeps unknown frontmatter", async () => {
    const { api, calls } = fake();
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    await click(btn(m.host, /Keep notes/));
    assert.equal(value(m.host, "Description"), "Keep notes");
    await type(field(m.host, "Description"), "Keep good notes");
    await click(btn(m.host, /^Save$/));
    assert.deepEqual(calls, [[{ path: { name: "alpha", id: "notes" }, body: { text: TEXT.replace("Keep notes", "Keep good notes") } }, { ifMatch: "e1" }]]);
  });

  it("keeps the saved text and saves again from the new etag while the read still answers the old copy", async () => {
    const { api, calls } = fake();
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "One");
    await click(btn(m.host, /^Save$/));
    assert.equal(value(m.host, "Description"), "One");
    await type(field(m.host, "Description"), "Two");
    await click(btn(m.host, /^Save$/));
    assert.deepEqual((calls[1] as unknown[])[1], { ifMatch: "e2" });
  });

  it("keeps the owner's text on a conflict and loads the newer version only when asked", async () => {
    let etag = "e1";
    const { api } = fake({
      getSkill: async () => ({ etag, text: etag === "e1" ? TEXT : TEXT.replace("Keep notes", "Theirs") }),
      putSkill: async () => {
        etag = "e9";
        throw fail("precondition_failed", 412);
      },
    });
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    await click(btn(m.host, /Keep notes/));
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    assert.match(text(m.host), /changed since you opened it/);
    assert.equal(value(m.host, "Description"), "Mine");
    assert.equal(btn(m.host, /^Save$/).disabled, true);
    await click(btn(m.host, /Load the newer version/));
    await click(btn(m.host, /Confirm: replace my text/));
    assert.equal(value(m.host, "Description"), "Theirs");
  });

  it("does not replace unsaved text on a live update of a pack skill", async () => {
    let revision = 3;
    const { api } = fake({}, { skillsGet: async () => ({ name: "review", revision, text: `---\nname: review\ndescription: r${revision}\n---\nx` }) });
    const hub = fakeHub();
    const m = await mountView(<SkillsSection />, { hash: "#/settings?page=skills&skill=review", api, hub });
    await type(field(m.host, "Description"), "Mine");
    revision = 4;
    await act(async () => {
      hub.emit("pack.skills", "pack.skills-changed");
      await tick();
    });
    assert.equal(value(m.host, "Description"), "Mine");
    assert.match(text(m.host), /changed since you opened it/);
  });

  it("deletes only after the confirm, with the loaded revision", async () => {
    const { api, calls } = fake();
    const m = await mountView(<SkillsSection />, { hash: "#/settings?page=skills&skill=review", api });
    await click(btn(m.host, /Delete skill/));
    assert.equal(calls.length, 0);
    await click(btn(m.host, /Confirm: delete skill/));
    assert.deepEqual(calls, [[{ path: { id: "review" }, query: { basedOnRevision: 3 } }]]);
    assert.match(text(m.host), /Skill review deleted/);
  });

  it("shows a read-only skill without save or delete", async () => {
    const { api } = fake({ getSkill: async () => ({ etag: "e1", text: TEXT, readOnly: true }) });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    assert.match(text(m.host), /Read-only/);
    assert.equal(btn(m.host, /^Save$/), undefined);
    assert.equal(btn(m.host, /Delete skill/), undefined);
  });

  it("explains skills and offers a new one when there are none", async () => {
    const { api } = fake({ listSkills: async () => ({ skills: [] }) });
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    assert.match(text(m.host), /A skill is a saved set of instructions/);
    assert.equal(btn(m.host, /New skill/).disabled, false);
  });

  it("says why the list can't be read (offline wolf, old hub) and retries", async () => {
    let error = fail("machine_offline", 503);
    const { api } = fake({
      listSkills: async () => {
        throw error;
      },
    });
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    assert.match(text(m.host), /alpha is offline/);
    error = fail("not_found", 404);
    await click(btn(m.host, /Retry/));
    assert.match(text(m.host), /too old for skills/);
  });

  it("turns writing off for a viewer and while the hub is unreachable", async () => {
    const { api } = fake();
    const viewer = {
      ...api,
      settings: {
        get: async () => {
          throw fail("forbidden", 403);
        },
      },
    };
    const m = await mountView(<SkillsSection />, { hash: "#/settings?page=skills", api: viewer });
    assert.match(text(m.host), /Only the owner can change skills/);
    assert.equal(btn(m.host, /New skill/).disabled, true);
    unmountView();
    const connection = createConnectionStore();
    connection.report("fail");
    const off = await mountView(<SkillsSection />, { hash: "#/settings?page=skills", api, connection });
    assert.equal(btn(off.host, /New skill/).disabled, true);
  });
});
