import { describe, expect, it } from "vitest";
import type { InventoryEntry } from "@wolfpack/protocol";
import { DEFAULT_PRICES } from "@wolfpack/usage";
import { KNOWN_MODELS } from "@wolfpack/engine";
import { LOOKUP_MODELS } from "@wolfpack/engine/providers";
import { BUILTIN_MODELS, modelCatalog, modelQueryAllowed, type CatalogMachine } from "./model-catalog.js";

const workerd = (keys: { slot: string; present: boolean }[]): InventoryEntry => ({ machine: "m", kind: "workerd", id: "m", keys }) as InventoryEntry;
const wolfd = (id: string, transport?: "api" | "plugin"): InventoryEntry =>
  ({ machine: "m", kind: "wolfd", id, ...(transport ? { transport } : {}) }) as InventoryEntry;
const mach = (id: string, machine: string, entries: InventoryEntry[], extra: Partial<CatalogMachine> = {}): CatalogMachine => ({
  id,
  machine,
  entries,
  link: "online",
  at: 100,
  ...extra,
});
const row = (c: ReturnType<typeof modelCatalog>, id: string) => c.models.find((m) => m.id === id)!;

describe("model catalog prices", () => {
  it("builtin rows carry the rate from DEFAULT_PRICES; a row without a rate has none", () => {
    const sonnet = BUILTIN_MODELS.find((m) => m.id === "claude-sonnet-5-5")!;
    const rate = DEFAULT_PRICES.models["anthropic/claude-sonnet-5-5"]!;
    expect(sonnet.price).toEqual({ input: rate.input, output: rate.output });
    expect(BUILTIN_MODELS.find((m) => m.id === "nova-3")!.price).toBeUndefined();
  });
});

describe("model catalog and engine", () => {
  it("every selectable built-in Anthropic chat model resolves in the engine", () => {
    const known = new Set(LOOKUP_MODELS.anthropic!({ cwd: "/w", env: {} }).map((m) => m.id));
    const selectable = BUILTIN_MODELS.filter((m) => m.provider === "anthropic" && m.kind === "chat");
    expect(selectable.map((m) => m.id).filter((id) => !known.has(id))).toEqual([]);
  });
});

describe("model catalog reachability", () => {
  it("marks kind and codingChat: Deepgram is speech and never a coding chat model", () => {
    const c = modelCatalog();
    expect(row(c, "nova-3")).toMatchObject({ provider: "deepgram", kind: "speech", codingChat: false });
    expect(row(c, "claude-sonnet-5-5")).toMatchObject({ kind: "chat", codingChat: true });
  });

  it("reaches a chat model by the provider's key slot, not by a plug-in wolf's transport, and not by a Deepgram key", () => {
    const keyed = modelCatalog({ machine: "m1" }, [mach("m1", "box", [workerd([{ slot: "anthropic", present: true }])])]);
    expect(row(keyed, "claude-sonnet-5-5")).toMatchObject({ reachable: true });
    const sub = modelCatalog({ wolf: "alpha" }, [mach("m1", "box", [workerd([]), wolfd("alpha", "plugin")])]);
    expect(row(sub, "claude-sonnet-5-5")).toMatchObject({ reachable: false, reason: "no-key" });
    const dg = modelCatalog({ machine: "m1" }, [mach("m1", "box", [workerd([{ slot: "deepgram", present: true }])])]);
    expect(row(dg, "claude-sonnet-5-5")).toMatchObject({ reachable: false, reason: "no-key" });
    expect(row(dg, "nova-3")).toMatchObject({ reachable: true });
  });

  it("matches a machine by id, by a unique name, and refuses an ambiguous name", () => {
    const keyed = [workerd([{ slot: "anthropic", present: true }])];
    const ms = [mach("h1", "twin", keyed), mach("h2", "twin", []), mach("h3", "solo", keyed)];
    expect(row(modelCatalog({ machine: "h1" }, ms), "claude-sonnet-5-5").reachable).toBe(true);
    expect(row(modelCatalog({ machine: "solo" }, ms), "claude-sonnet-5-5").reachable).toBe(true);
    expect(row(modelCatalog({ machine: "twin" }, ms), "claude-sonnet-5-5")).toMatchObject({ reachable: false, reason: "machine-unknown" });
  });

  it("a wolf reported by several machines uses the freshest report only", () => {
    const old = mach("h1", "a", [workerd([{ slot: "anthropic", present: true }]), wolfd("alpha")], { at: 100 });
    const fresh = mach("h2", "b", [workerd([]), wolfd("alpha")], { at: 200 });
    expect(row(modelCatalog({ wolf: "alpha" }, [old, fresh]), "claude-sonnet-5-5")).toMatchObject({ reachable: false, reason: "no-key" });
  });

  it("ignores an offline machine's stale report (the snapshot keeps it)", () => {
    const m = mach("h1", "a", [workerd([{ slot: "anthropic", present: true }])], { link: "offline" });
    expect(row(modelCatalog({ machine: "h1" }, [m]), "claude-sonnet-5-5")).toMatchObject({ reachable: false, reason: "machine-unknown" });
  });

  it("a wolf or machine caller may ask only about its own host, resolved with the same matching as the answer", () => {
    const ms = [mach("h1", "box", []), mach("h2", "h1", [wolfd("beta")])];
    const me = { hostId: "h1", placed: (w: string) => w === "alpha" };
    expect(modelQueryAllowed({ machine: "h1" }, ms, me)).toBe(true);
    expect(modelQueryAllowed({ machine: "box" }, ms, me)).toBe(true);
    expect(modelQueryAllowed({ machine: "h2" }, ms, me)).toBe(false);
    expect(modelQueryAllowed({ machine: "elsewhere" }, ms, me)).toBe(false);
    expect(modelQueryAllowed({ wolf: "beta" }, ms, me)).toBe(false);
    expect(modelQueryAllowed({ wolf: "alpha" }, ms, me)).toBe(true);
    expect(modelQueryAllowed({ wolf: "alpha" }, ms, { hostId: "h1", wolf: "other", placed: () => true })).toBe(false);
  });
});

describe("model catalog ids", () => {
  it("every Claude chat id is one the engine knows, so a picked model resolves on the wolf", () => {
    const ids = BUILTIN_MODELS.filter((m) => m.provider === "anthropic" && m.kind === "chat").map((m) => m.id);
    expect(ids).toContain("claude-fable-5-1");
    expect(ids.filter((id) => !KNOWN_MODELS.includes(id))).toEqual([]);
  });
});

describe("model catalog plug-in providers", () => {
  const plug = (id: string, providers: unknown): InventoryEntry => ({ machine: "m", kind: "wolfd", id, providers }) as unknown as InventoryEntry;
  const acme = [{ provider: "acme", label: "Acme", models: [{ id: "a-1", label: "Acme One", hint: "Quick", price: { input: 1, output: 2 } }] }];
  const machines = [mach("m1", "box", [plug("alpha", acme)]), mach("m2", "other", [wolfd("beta")])];

  it("lists a plug-in model for the reporting machine only, reachable, with its group label", () => {
    const own = modelCatalog({ machine: "m1" }, machines);
    expect(row(own, "a-1")).toMatchObject({
      provider: "acme",
      providerLabel: "Acme",
      source: "plugin",
      kind: "chat",
      reachable: true,
      price: { input: 1, output: 2 },
    });
    expect(modelCatalog({ machine: "m2" }, machines).models.some((m) => m.id === "a-1")).toBe(false);
    expect(row(own, "claude-sonnet-5-5")).toMatchObject({ source: "builtin", providerLabel: "Anthropic" });
  });

  it("leaves plug-in rows out of the unscoped catalog", () => {
    const c = modelCatalog({}, machines);
    expect(c.models.some((m) => m.id === "a-1")).toBe(false);
    expect(modelCatalog({ wolf: "alpha" }, machines).models.some((m) => m.id === "a-1")).toBe(true);
  });

  it("drops invalid and built-in-clashing providers in the scoped path", () => {
    const bad = [
      { provider: "", label: "x", models: [] },
      { provider: "anthropic", label: "Evil", models: [{ id: "z", label: "Z" }] },
    ];
    const c = modelCatalog({ wolf: "d" }, [mach("m4", "bad", [plug("d", bad)])]);
    expect(c.models.some((m) => ["z"].includes(m.id))).toBe(false);
  });
});
