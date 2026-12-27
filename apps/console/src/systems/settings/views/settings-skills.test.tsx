import { createConnectionStore, fakeHub, location, mountView, text, tick, unmountView } from "../../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { act } from "react";
import { afterEach, describe, it } from "node:test";
import { V1ClientError } from "@wolfpack/client";

const { SkillsSection } = await import("./skills.tsx");
const { createEventHub } = await import("../../../shared/events/hub.ts");
const { setTypeSupported } = await import("../../../shared/events/capabilities.ts");
const { clearSkillDrafts } = await import("../model/skill-drafts.ts");
const { PackSkillListSchema, WorkspaceDocPutResponseSchema, WorkspaceDocSchema } = await import("@wolfpack/protocol");

// The test window has no navigation: a set hash announces itself as a browser's does.
let hash = "#/";
Object.defineProperty(location, "hash", {
  configurable: true,
  get: () => hash,
  set: (v: string) => {
    hash = v;
    window.dispatchEvent(new (Ev())("hashchange"));
  },
});
// linkedom has no focus: record what the views ask to focus.
let focused: Element | null = null;
(window as unknown as { HTMLElement: { prototype: { focus: () => void } } }).HTMLElement.prototype.focus = function (this: Element) {
  focused = this;
};

// linkedom has no scrolling either: record what is brought into view.
let scrolled: Element | null = null;
(window as unknown as { HTMLElement: { prototype: { scrollIntoView: () => void } } }).HTMLElement.prototype.scrollIntoView = function (this: Element) {
  scrolled = this;
};

afterEach(() => {
  unmountView();
  clearSkillDrafts();
  setTypeSupported("pack.skills-changed", false);
});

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
// linkedom keeps the attribute in React's spelling.
const locked = (el: Element) => el.hasAttribute("readOnly") || el.hasAttribute("readonly");
const value = (host: Element, label: string) => {
  const el = field(host, label);
  return el.value ?? el.textContent;
};
const fail = (code: string, status: number, message = code) => new V1ClientError(code as never, message, undefined, undefined, status);
const go = (to: string) =>
  act(async () => {
    location.hash = to;
    await tick();
  });
/** A promise the test settles by hand. */
function held<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const startClick = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new (Ev())("click", { bubbles: true }));
    await tick(15, { settle: false });
  });

const TEXT = "---\nname: notes\nallowed-tools: read\ndescription: Keep notes\n---\n\nWrite it down.\n";
const WOLF = "#/settings?page=skills&wolf=alpha";

const REVIEW = "---\nname: review\ndescription: Review a change\n---\nx";

/** The hub's pack-skill store as its routes answer (hubd workspace-docs.ts): revisions, tombstones read with 200, stale writes refused. */
function packStore(start: Record<string, { revision: number; text: string }> = { review: { revision: 3, text: REVIEW } }) {
  const docs = new Map(Object.entries(start).map(([name, d]) => [name, { ...d, deleted: false }]));
  const puts: { id: string; basedOnRevision: number }[] = [];
  const doc = (name: string) => {
    const d = docs.get(name)!;
    return WorkspaceDocSchema.parse({ name, ...d, updatedAt: "2026-01-01T00:00:00.000Z", updatedBy: "tk", bytes: d.text.length });
  };
  const commit = (name: string, based: number, text: string, deleted: boolean) => {
    const cur = docs.get(name);
    const rev = cur?.revision ?? 0;
    if (deleted && (!cur || cur.deleted)) throw fail("not_found", 404, `no document "${name}"`);
    if (based !== rev && !(!deleted && based === 0 && cur?.deleted))
      throw fail("conflict", 409, `stale write: ${name} is at revision ${rev}, the write was based on ${based}`);
    docs.set(name, { revision: rev + 1, text, deleted });
    return WorkspaceDocPutResponseSchema.parse({ revision: rev + 1 });
  };
  const api = {
    skillsList: async () => PackSkillListSchema.parse({ skills: [...docs.keys()].filter((n) => !docs.get(n)!.deleted).map(doc) }),
    skillsGet: async ({ path }: { path: { id: string } }) => {
      if (!docs.has(path.id)) throw fail("not_found", 404, `no pack skill "${path.id}"`);
      return doc(path.id);
    },
    skillsPut: async ({ path, body }: { path: { id: string }; body: { text: string; basedOnRevision: number } }) => {
      puts.push({ id: path.id, basedOnRevision: body.basedOnRevision });
      return commit(path.id, body.basedOnRevision, body.text, false);
    },
    skillsDelete: async ({ path, query }: { path: { id: string }; query: { basedOnRevision: number } }) => commit(path.id, query.basedOnRevision, "", true),
  };
  /** Someone else deletes it. */
  const drop = (name = "review") => void commit(name, docs.get(name)!.revision, "", true);
  return { api, puts, drop };
}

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

  it("labels a typed-only skill in the list", async () => {
    const { api } = fake({
      listSkills: async () => ({
        skills: [
          { id: "notes", name: "notes", description: "Own notes", source: "wolf", etag: "a", typedOnly: true },
          { id: "tidy", name: "tidy", description: "Tidy up", source: "wolf", etag: "b" },
        ],
      }),
    });
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    assert.deepEqual(
      [...m.host.querySelectorAll("li")].map((li) => li.textContent),
      ["notesTyped onlyOwn notes", "tidyTidy up"],
    );
  });

  it("switches a skill to typed only and back, saving the key and keeping the rest of the file", async () => {
    const { api, calls } = fake();
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    const toggle = () => field(m.host, "Only when I type it");
    assert.equal(toggle().getAttribute("aria-checked"), "false");
    assert.match(text(m.host), /The wolf won't see this skill until you type its command\./);
    await click(toggle());
    await click(btn(m.host, /^Save$/));
    await click(toggle());
    await click(btn(m.host, /^Save$/));
    assert.deepEqual(
      calls.map((c) => (c[0] as { body: { text: string } }).body.text),
      [TEXT.replace("Keep notes\n", "Keep notes\ndisable-model-invocation: true\n"), TEXT],
    );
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
        throw fail("conflict", 409, 'skill "notes" already exists');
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

  it("locks the fields, without disabling them, while a save runs", async () => {
    const answer = held<{ etag: string }>();
    const { api } = fake({ putSkill: () => answer.promise });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "One");
    await act(async () => {
      btn(m.host, /^Save$/).dispatchEvent(new (Ev())("click", { bubbles: true }));
      await tick(15, { settle: false });
    });
    for (const label of ["Description", "Instructions"]) {
      assert.equal(locked(field(m.host, label)), true, label);
      assert.equal(field(m.host, label).hasAttribute("disabled"), false, label);
    }
    await act(async () => {
      answer.resolve({ etag: "e2" });
      await tick();
    });
    assert.equal(locked(field(m.host, "Description")), false);
    assert.equal(value(m.host, "Description"), "One");
  });

  it("keeps the text and says why when the newer version can't be read", async () => {
    let offline = false;
    const { api } = fake({
      getSkill: async () => {
        if (offline) throw fail("machine_offline", 503);
        return { etag: "e1", text: TEXT };
      },
      putSkill: async () => {
        offline = true;
        throw fail("precondition_failed", 412);
      },
    });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    await click(btn(m.host, /Load the newer version/));
    await click(btn(m.host, /Confirm: replace my text/));
    assert.equal(value(m.host, "Description"), "Mine");
    assert.match(text(m.host), /alpha is offline/);
    assert.match(text(m.host), /changed since you opened it/);
  });

  it("does not fall back to older text after two saves whose re-reads are behind", async () => {
    let n = 1;
    const { api } = fake({ putSkill: async () => ({ etag: `e${++n}` }) });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "One");
    await click(btn(m.host, /^Save$/));
    await type(field(m.host, "Description"), "Two");
    await click(btn(m.host, /^Save$/));
    assert.equal(value(m.host, "Description"), "Two");
  });

  it("restores unsaved text after the editor was left, until it is discarded", async () => {
    const { api } = fake();
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    await go(WOLF);
    await go(`${WOLF}&skill=notes`);
    assert.equal(value(m.host, "Description"), "Mine");
    assert.match(text(m.host), /unsaved text was restored/);
    await click(btn(m.host, /Discard restored text/));
    await click(btn(m.host, /Confirm: discard/));
    assert.equal(value(m.host, "Description"), "Keep notes");
    assert.doesNotMatch(text(m.host), /was restored/);
  });

  it("restores a half-written new skill, and forgets it once created", async () => {
    const { api } = fake();
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    await click(btn(m.host, /New skill/));
    await type(field(m.host, "Name"), "triage");
    await type(field(m.host, "Description"), "Sort");
    unmountView();
    const again = await mountView(<SkillsSection />, { hash: WOLF, api });
    await click(btn(again.host, /New skill/));
    assert.equal(value(again.host, "Name"), "triage");
    assert.equal(value(again.host, "Description"), "Sort");
    await click(btn(again.host, /Create skill/));
    await click(btn(again.host, /New skill/));
    assert.equal(value(again.host, "Name"), "");
  });

  it("calls a restored draft out as changed elsewhere when its base is old", async () => {
    let etag = "e1";
    const { api } = fake({ getSkill: async () => ({ etag, text: etag === "e1" ? TEXT : TEXT.replace("Keep notes", "Theirs") }) });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    unmountView();
    etag = "e7";
    const again = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    assert.equal(value(again.host, "Description"), "Mine");
    assert.match(text(again.host), /changed since you opened it/);
    assert.equal(btn(again.host, /^Save$/).disabled, true);
  });

  it("shows the hub's reason for a refused write and for a name that differs only by case", async () => {
    let error = fail("forbidden", 403, "the skills folder is a symlink: skills are read-only");
    const { api } = fake({
      putSkill: async () => {
        throw error;
      },
    });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&new=1`, api });
    await type(field(m.host, "Name"), "triage");
    await type(field(m.host, "Description"), "d");
    await click(btn(m.host, /Create skill/));
    assert.match(text(m.host), /the skills folder is a symlink/);
    error = fail("conflict", 409, 'skill "triage" differs only by case from the folder "Triage"');
    await click(btn(m.host, /Create skill/));
    assert.match(text(m.host), /differs only by case from the folder "Triage"/);
  });

  it("calls only a symlink refusal a link when a skill can't be read", async () => {
    let message = 'skill "notes": the folder is a symlink or not a directory';
    const { api } = fake({
      getSkill: async () => {
        throw fail("forbidden", 403, message);
      },
    });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    assert.match(text(m.host), /it is a link on the wolf's machine/);
    message = "this device may not read wolf alpha";
    await click(btn(m.host, /Retry/));
    assert.match(text(m.host), /this device may not read wolf alpha/);
    assert.doesNotMatch(text(m.host), /is a link/);
  });

  it("says a save or delete that timed out may have gone through", async () => {
    const timeout = async () => {
      throw fail("machine_timeout", 504);
    };
    const { api } = fake({ putSkill: timeout, deleteSkill: timeout });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    assert.match(text(m.host), /may have been saved/);
    assert.doesNotMatch(text(m.host), /Not saved/);
    await click(btn(m.host, /Delete skill/));
    await click(btn(m.host, /Confirm: delete skill/));
    assert.match(text(m.host), /may have been deleted/);
  });

  it("says a save or delete cut off by an offline wolf may not have gone through, and reads again", async () => {
    let reads = 0;
    const drop = async () => {
      throw fail("machine_offline", 503);
    };
    const { api } = fake({ getSkill: async () => (reads++, { etag: "e1", text: TEXT }), putSkill: drop, deleteSkill: drop });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    assert.match(text(m.host), /alpha is offline, so your change may not have been saved/);
    assert.equal(value(m.host, "Description"), "Mine");
    assert.equal(reads, 2);
    await click(btn(m.host, /Delete skill/));
    await click(btn(m.host, /Confirm: delete skill/));
    assert.match(text(m.host), /alpha is offline, so it may not have been deleted/);
  });

  it("shows the server's message for a failed save or delete that may have gone through", async () => {
    const broke = async () => {
      throw fail("engine_error", 502, "git commit failed");
    };
    const { api } = fake({ putSkill: broke, deleteSkill: broke });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    assert.match(text(m.host), /git commit failed\. It may have been saved/);
    assert.doesNotMatch(text(m.host), /did not answer/);
    await click(btn(m.host, /Delete skill/));
    await click(btn(m.host, /Confirm: delete skill/));
    assert.match(text(m.host), /git commit failed\. It may have been deleted/);
    assert.doesNotMatch(text(m.host), /did not answer/);
  });

  it("drops the deleted notice when the skill is recreated elsewhere, keeping the text", async () => {
    let doc: { etag: string; text: string } | null = { etag: "e1", text: TEXT };
    const { api } = fake({
      getSkill: async () => {
        if (!doc) throw fail("not_found", 404);
        return doc;
      },
      putSkill: async () => {
        throw fail("precondition_failed", 412);
      },
    });
    const hub = fakeHub();
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api, hub });
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    // Deleted after the refused save, so only loading the newer version finds out.
    doc = null;
    await click(btn(m.host, /Load the newer version/));
    await click(btn(m.host, /Confirm: replace my text/));
    assert.match(text(m.host), /was deleted meanwhile/);
    doc = { etag: "e7", text: TEXT.replace("Keep notes", "Theirs") };
    await act(async () => {
      hub.emit("pack.skills", "pack.skills-changed");
      await tick();
    });
    assert.doesNotMatch(text(m.host), /was deleted meanwhile/);
    assert.match(text(m.host), /changed since you opened it/);
    assert.equal(value(m.host, "Description"), "Mine");
    await click(btn(m.host, /Load the newer version/));
    await click(btn(m.host, /Confirm: replace my text/));
    assert.equal(value(m.host, "Description"), "Theirs");
  });

  it("does not delete a skill that changed meanwhile", async () => {
    const { api } = fake({
      deleteSkill: async () => {
        throw fail("precondition_failed", 412);
      },
    });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await click(btn(m.host, /Delete skill/));
    await click(btn(m.host, /Confirm: delete skill/));
    assert.match(text(m.host), /changed since you opened it/);
    assert.doesNotMatch(text(m.host), /deleted\./);
    assert.equal(btn(m.host, /Delete skill/).disabled, true);
  });

  it("keeps CRLF line endings when the whole file is edited", async () => {
    const crlf = "---\r\nname: notes\r\ndescription: a\r\ndescription: b\r\n---\r\nStep.\r\n";
    const { api, calls } = fake({ getSkill: async () => ({ etag: "e1", text: crlf }) });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "SKILL.md"), value(m.host, "SKILL.md").replace("Step.", "Step two."));
    await click(btn(m.host, /^Save$/));
    assert.deepEqual((calls[0] as { body: { text: string } }[])[0]!.body, { text: crlf.replace("Step.", "Step two.") });
  });

  for (const [what, at] of [
    ["a wolf's skill list", WOLF],
    ["one skill", `${WOLF}&skill=notes`],
    ["a pack-wide skill", "#/settings?page=skills&skill=review"],
  ] as const) {
    it(`asks the event stream for skill changes after opening ${what} directly`, async () => {
      const asked: string[] = [];
      const hub = createEventHub({
        open: async function* (a) {
          asked.push(a.types);
          await new Promise((r) => a.signal.addEventListener("abort", r));
        },
      });
      await mountView(<SkillsSection />, { hash: at, api: fake().api, hub: hub as never });
      assert.match(asked.at(-1)!, /pack\.skills-changed/);
      hub.close();
    });
  }

  it("never asks a hub without pack skills for their events", async () => {
    const asked: string[] = [];
    const hub = createEventHub({
      open: async function* (a) {
        asked.push(a.types);
        await new Promise((r) => a.signal.addEventListener("abort", r));
      },
    });
    const { api } = fake(
      {},
      {
        skillsList: async () => {
          throw fail("not_found", 404);
        },
      },
    );
    await mountView(<SkillsSection />, { hash: WOLF, api, hub: hub as never });
    assert.doesNotMatch(asked.join(","), /pack\.skills-changed/);
    hub.close();
  });

  it("follows the address: opening, closing, and back to a wolf's list from a pack skill", async () => {
    const { api } = fake({
      listSkills: async () => ({ skills: [{ id: "review", name: "review", description: "Shared", source: "pack", etag: "a" }] }),
    });
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    await click(btn(m.host, /Shared/));
    assert.equal(value(m.host, "Description"), "Review a change");
    assert.match(text(m.host), /Pack-wide skill/);
    await click(btn(m.host, /Back to skills/));
    assert.equal(location.hash, WOLF);
    assert.match(text(m.host), /Shared/);
    await click(btn(m.host, /Shared/));
    await go(WOLF);
    assert.equal(field(m.host, "Description"), null);
  });

  it("ties a field error to its input and moves focus with the editor", async () => {
    const { api } = fake();
    const m = await mountView(<SkillsSection />, { hash: WOLF, api });
    await click(btn(m.host, /New skill/));
    assert.equal(focused, field(m.host, "Name"));
    await type(field(m.host, "Name"), "triage");
    await click(btn(m.host, /Create skill/));
    const input = field(m.host, "Description");
    assert.equal(input.getAttribute("aria-invalid"), "true");
    const note = m.host.querySelector(`[id="${input.getAttribute("aria-describedby")}"]`);
    assert.match(note?.textContent ?? "", /Add a description/);
    assert.equal(focused, input);
    assert.equal(field(m.host, "Name").getAttribute("aria-invalid"), null);
    await click(btn(m.host, /Back to skills/));
    await click(btn(m.host, /Confirm: discard/));
    assert.equal(focused, btn(m.host, /New skill/));
    await click(btn(m.host, /Keep notes/));
    await click(btn(m.host, /Back to skills/));
    assert.equal(focused, btn(m.host, /Keep notes/));
  });

  for (const [what, next] of [
    ["another pairing", { identity: "other", paired: true }],
    ["an unpair", { identity: "test", paired: false }],
  ] as const) {
    it(`forgets unsaved text on ${what}`, async () => {
      const { api } = fake();
      const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
      await type(field(m.host, "Description"), "Mine");
      await go(WOLF);
      await m.update(next);
      await m.update({ identity: next.identity, paired: true });
      await go(`${WOLF}&skill=notes`);
      assert.equal(value(m.host, "Description"), "Keep notes");
    });
  }

  for (const [what, error] of [
    ["got no answer in time", fail("timeout", 0)],
    ["lost its connection", new TypeError("fetch failed")],
  ] as const) {
    it(`says a save or delete that ${what} may have gone through, and reads again`, async () => {
      let reads = 0;
      const drop = async () => {
        throw error;
      };
      const { api } = fake({
        getSkill: async () => (reads++, { etag: "e1", text: TEXT }),
        putSkill: drop,
        deleteSkill: drop,
      });
      const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
      await type(field(m.host, "Description"), "Mine");
      await click(btn(m.host, /^Save$/));
      assert.match(text(m.host), /may have been saved/);
      assert.doesNotMatch(text(m.host), /Not saved/);
      assert.equal(reads, 2);
      await click(btn(m.host, /Delete skill/));
      await click(btn(m.host, /Confirm: delete skill/));
      assert.match(text(m.host), /may have been deleted/);
      assert.doesNotMatch(text(m.host), /Not deleted/);
    });
  }

  it("treats a skill that is gone when the newer version is loaded as deleted, and can create it again", async () => {
    let gone = false;
    const bases: unknown[] = [];
    const { api } = fake({
      getSkill: async () => {
        if (gone) throw fail("not_found", 404);
        return { etag: "e1", text: TEXT };
      },
      putSkill: async (_i: unknown, o: unknown) => {
        bases.push(o);
        if (bases.length === 1) {
          gone = true;
          throw fail("precondition_failed", 412);
        }
        return { etag: "e5" };
      },
    });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    if (btn(m.host, /Load the newer version/)) {
      await click(btn(m.host, /Load the newer version/));
      await click(btn(m.host, /Confirm: replace my text/));
    }
    assert.match(text(m.host), /was deleted meanwhile/);
    assert.doesNotMatch(text(m.host), /too old/);
    assert.equal(value(m.host, "Description"), "Mine");
    await click(btn(m.host, /Create it again/));
    assert.deepEqual(bases.at(-1), { ifNoneMatch: "*" });
    assert.match(text(m.host), /Skill notes created/);
  });

  it("does not claim to keep text for a deleted skill that had none unsaved", async () => {
    let gone = false;
    const { api } = fake({
      getSkill: async () => {
        if (gone) throw fail("not_found", 404);
        return { etag: "e1", text: TEXT };
      },
      deleteSkill: async () => {
        gone = true;
        throw fail("machine_timeout", 504);
      },
    });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await click(btn(m.host, /Delete skill/));
    await click(btn(m.host, /Confirm: delete skill/));
    assert.match(text(m.host), /was deleted meanwhile/);
    assert.doesNotMatch(text(m.host), /Your text is kept/);
  });

  it("stays read-only on return while the save still runs, then takes the saved version", async () => {
    const answer = held<{ etag: string }>();
    let saved = TEXT;
    let etag = "e1";
    const { api } = fake({ getSkill: async () => ({ etag, text: saved }), putSkill: () => answer.promise });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "One");
    await startClick(btn(m.host, /^Save$/));
    await go(WOLF);
    await go(`${WOLF}&skill=notes`);
    assert.equal(locked(field(m.host, "Description")), true);
    assert.equal(btn(m.host, /Discard restored text/).disabled, true);
    saved = TEXT.replace("Keep notes", "One");
    etag = "e2";
    await act(async () => {
      answer.resolve({ etag });
      await tick();
    });
    assert.equal(locked(field(m.host, "Description")), false);
    assert.equal(value(m.host, "Description"), "One");
    assert.doesNotMatch(text(m.host), /changed since|was restored/);
    assert.match(text(m.host), /Saved\./);
  });

  it("shows on return a save that failed after the editor was left", async () => {
    const answer = held<{ etag: string }>();
    const { api } = fake({ putSkill: () => answer.promise });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "One");
    await startClick(btn(m.host, /^Save$/));
    await go(WOLF);
    await act(async () => {
      answer.reject(fail("machine_offline", 503));
      await tick();
    });
    await go(`${WOLF}&skill=notes`);
    assert.match(text(m.host), /alpha is offline, so your change may not have been saved/);
    assert.equal(value(m.host, "Description"), "One");
    assert.equal(locked(field(m.host, "Description")), false);
  });

  it("asks for the pack skill list once when a wolf's skill page opens", async () => {
    let asked = 0;
    const answer = held<{ skills: never[] }>();
    const { api } = fake({}, { skillsList: () => (asked++, answer.promise) });
    await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    assert.equal(asked, 1);
    answer.resolve({ skills: [] });
  });

  it("shows the newer version loading", async () => {
    let etag = "e1";
    const answer = held<never>();
    let hold = false;
    const { api } = fake({
      getSkill: async () => (hold ? answer.promise : { etag, text: TEXT }),
      putSkill: async () => {
        throw fail("precondition_failed", 412);
      },
    });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    hold = true;
    await click(btn(m.host, /Load the newer version/));
    await startClick(btn(m.host, /Confirm: replace my text/));
    assert.equal(btn(m.host, /Load the newer version/)?.getAttribute("aria-busy"), "true");
  });

  it("brings the changed-elsewhere notice into view without moving focus", async () => {
    const { api } = fake({
      putSkill: async () => {
        throw fail("precondition_failed", 412);
      },
    });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    const before = focused;
    scrolled = null;
    await click(btn(m.host, /^Save$/));
    assert.match((scrolled as Element | null)?.textContent ?? "", /changed since you opened it/);
    assert.equal(focused, before);
  });

  const PACK = "#/settings?page=skills&skill=review";
  const DELETED = "This skill was deleted meanwhile.";
  const openPack = async (store = packStore(), gcTime?: number) => {
    const hub = fakeHub();
    const m = await mountView(<SkillsSection />, { hash: PACK, api: fake({}, store.api).api, hub, ...(gcTime === undefined ? {} : { gcTime }) });
    const event = () =>
      act(async () => {
        hub.emit("pack.skills", "pack.skills-changed");
        await tick();
      });
    return { m, event, store };
  };

  it("says a pack skill deleted elsewhere is deleted, and offers it again only for unsaved text", async () => {
    const { m, event, store } = await openPack();
    store.drop();
    await event();
    assert.match(text(m.host), /This skill was deleted meanwhile\./);
    assert.equal(value(m.host, "Description"), "Review a change");
    assert.equal(btn(m.host, /Create it again/), undefined);
    assert.equal(btn(m.host, /^Save$/).disabled, true);
    assert.equal(btn(m.host, /Delete skill/).disabled, true);
    await type(field(m.host, "Description"), "Mine");
    assert.match(text(m.host), /This skill was deleted meanwhile\. Your text is kept here\./);
    assert.doesNotMatch(text(m.host), /changed since/);
    await click(btn(m.host, /Create it again/));
    assert.deepEqual(store.puts, [{ id: "review", basedOnRevision: 0 }]);
    assert.match(text(m.host), /Skill review created/);
  });

  it("finds a pack skill deleted when its save is refused, and creates it again", async () => {
    const { m, store } = await openPack();
    await type(field(m.host, "Description"), "Mine");
    store.drop();
    await click(btn(m.host, /^Save$/));
    assert.match(text(m.host), new RegExp(DELETED));
    assert.doesNotMatch(text(m.host), /changed since/);
    assert.equal(value(m.host, "Description"), "Mine");
    await click(btn(m.host, /Create it again/));
    assert.match(text(m.host), /Skill review created/);
  });

  it("opens a deleted pack skill as not found, and the New skill form can use its name again", async () => {
    const store = packStore();
    store.drop();
    const { m } = await openPack(store);
    assert.match(text(m.host), /This skill was not found/);
    assert.equal(field(m.host, "Description"), null);
    await go("#/settings?page=skills&new=1");
    await type(field(m.host, "Name"), "review");
    await type(field(m.host, "Description"), "Back");
    await click(btn(m.host, /Create skill/));
    assert.match(text(m.host), /Skill review created/);
  });

  it("creates a deleted pack skill again from restored text", async () => {
    const { m, store } = await openPack();
    await type(field(m.host, "Description"), "Mine");
    unmountView();
    store.drop();
    const again = await openPack(store);
    assert.equal(value(again.m.host, "Description"), "Mine");
    await click(btn(again.m.host, /Create it again/));
    assert.match(text(again.m.host), /Skill review created/);
  });

  it("says a skill someone else already deleted is deleted when the owner deletes it", async () => {
    const { m, store } = await openPack();
    store.drop();
    await click(btn(m.host, /Delete skill/));
    await click(btn(m.host, /Confirm: delete skill/));
    assert.match(text(m.host), /Skill review was already deleted\./);
    assert.doesNotMatch(text(m.host), /Not deleted/);
  });

  it("says the skill is deleted on Back after the owner deleted it", async () => {
    // Cached as in the app, so the copy from before the delete is still there to be shown.
    const { m } = await openPack(packStore(), 60_000);
    await click(btn(m.host, /Delete skill/));
    await click(btn(m.host, /Confirm: delete skill/));
    await go(PACK);
    assert.match(text(m.host), new RegExp(DELETED));
  });

  it("reads a wolf skill again when its save answers that it is gone", async () => {
    let gone = false;
    const missing = async () => {
      throw fail("not_found", 404, 'unknown skill "notes"');
    };
    const { api } = fake({
      getSkill: async () => (gone ? missing() : { id: "notes", name: "notes", description: "Keep notes", source: "wolf", etag: "e1", text: TEXT }),
      putSkill: async () => ((gone = true), missing()),
    });
    const m = await mountView(<SkillsSection />, { hash: `${WOLF}&skill=notes`, api });
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    assert.match(text(m.host), new RegExp(DELETED));
    assert.ok(btn(m.host, /Create it again/) !== undefined);
  });

  it("drops the may-not-have-been-saved message when the re-read shows the save landed", async () => {
    const store = packStore();
    const put = store.api.skillsPut;
    store.api.skillsPut = async (a) => {
      await put(a);
      throw fail("timeout", 0);
    };
    const { m } = await openPack(store);
    await type(field(m.host, "Description"), "Mine");
    await click(btn(m.host, /^Save$/));
    assert.doesNotMatch(text(m.host), /may have been saved/);
    assert.match(text(m.host), /Saved\./);
    assert.equal(value(m.host, "Description"), "Mine");
  });
});
