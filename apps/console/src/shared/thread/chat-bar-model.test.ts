import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SWITCHER_RECENT, ATTACHED_KEY, buildSwitcher, loadAttached, saveAttached, pickOwnerWolf, type BarThread, type KeyValueStore } from "./chat-bar.ts";
import { KEYBOARD_ACTIONS, actionForBinding, bindingForAction, loadOverrides, saveOverrides } from "../ui/keyboard.ts";

const mem = () => {
  const m = new Map<string, string>();
  const s: KeyValueStore = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
  return { m, s };
};
const wolves = [{ name: "lib", librarian: true }, { name: "howler" }];
const t = (id: string, o: Partial<BarThread> = {}): BarThread => ({ id, title: id, kind: "feature", ...o });
const threads = {
  howler: [
    t("howler/home", { kind: "home", title: "Home" }),
    t("howler/f1"),
    t("howler/f2", { status: "needs-you" }),
    t("howler/sub", { kind: "subagent", parentThreadId: "howler/f1" }),
    t("howler/old", { closed: true }),
  ],
  lib: [t("lib/home", { kind: "home" })],
};

describe("attached thread store", () => {
  it("persists and restores", () => {
    const { s } = mem();
    saveAttached(s, { wolf: "howler", slug: "f1", threadId: "howler/f1" });
    assert.deepEqual(loadAttached(s), { wolf: "howler", slug: "f1", threadId: "howler/f1" });
    s.setItem(ATTACHED_KEY, "garbage");
    assert.equal(loadAttached(s), null);
  });
  it("a thread stored under the old popped-out key becomes the attached thread, once", () => {
    const { m, s } = mem();
    m.set("wolfpack:chatbar:popped-out", JSON.stringify({ wolf: "howler", slug: "f1", threadId: "howler/f1" }));
    assert.deepEqual(loadAttached(s), { wolf: "howler", slug: "f1", threadId: "howler/f1" });
    assert.equal(m.has("wolfpack:chatbar:popped-out"), false, "the old key is gone");
    assert.deepEqual(loadAttached(s), { wolf: "howler", slug: "f1", threadId: "howler/f1" }, "now read from the new key");
  });
  it("owner wolf is the first online non-librarian", () => {
    assert.equal(pickOwnerWolf(wolves), "howler");
    assert.equal(
      pickOwnerWolf([
        { name: "lib", librarian: true },
        { name: "x", status: "offline" },
      ]),
      "lib",
    );
  });
});

describe("switcher", () => {
  it("the switcher cut-off is the named constant", () => {
    const many = Array.from({ length: SWITCHER_RECENT + 4 }, (_, i) => t(`howler/n${i}`));
    const g = buildSwitcher(wolves, { howler: [t("howler/home", { kind: "home" }), ...many] });
    assert.equal(g[0]!.entries.length, 1 + SWITCHER_RECENT);
  });
  it("wolves and threads waiting on the owner sort first with an amber count; the rest keep a stable order", () => {
    const ws = [{ name: "lib", librarian: true }, { name: "howler" }, { name: "alpha" }, { name: "sfo", status: "online" }];
    const ts = {
      lib: [t("lib/home", { kind: "home" })],
      howler: [t("howler/home", { kind: "home" }), t("howler/a"), t("howler/b"), t("howler/c", { status: "needs-you" })],
      alpha: [t("alpha/home", { kind: "home" }), t("alpha/x"), t("alpha/y"), t("alpha/z", { status: "needs-you" })],
      sfo: [t("sfo/home", { kind: "home", status: "needs-you" })],
    };
    // alpha/x has a paged ask pending on its open page (the page-pending store), though its list row still says idle.
    const g = buildSwitcher(ws, ts, (wolf, id) => wolf === "alpha" && id === "alpha/x");
    // Waiting wolves lead (most waiting first), then the owner wolf, then the roster order.
    assert.deepEqual(
      g.map((x) => [x.wolf, x.needsYou]),
      [
        ["alpha", 2],
        ["howler", 1],
        ["sfo", 1],
        ["lib", 0],
      ],
    );
    // Inside a wolf: waiting threads first (newest first), then the home thread, then the rest newest first.
    assert.deepEqual(
      g[0]!.entries.map((e) => [e.threadId, e.needsYou]),
      [
        ["alpha/z", true],
        ["alpha/x", true],
        ["alpha/home", false],
        ["alpha/y", false],
      ],
    );
    assert.deepEqual(
      g[2]!.entries.map((e) => e.threadId),
      ["sfo/home"],
    );
    assert.equal(g[3]!.status, "online");
  });
});
