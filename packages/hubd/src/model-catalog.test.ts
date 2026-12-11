import { describe, expect, it } from "vitest";
import type { InventoryEntry } from "@wolfpack/protocol";
import { modelCatalog, modelQueryAllowed, type CatalogMachine } from "./model-catalog.js";

const workerd = (keys: { slot: string; present: boolean }[]): InventoryEntry => ({ machine: "m", kind: "workerd", id: "m", keys } as InventoryEntry);
const wolfd = (id: string, transport?: "api" | "subscription"): InventoryEntry => ({ machine: "m", kind: "wolfd", id, ...(transport ? { transport } : {}) } as InventoryEntry);
const mach = (id: string, machine: string, entries: InventoryEntry[], extra: Partial<CatalogMachine> = {}): CatalogMachine => ({ id, machine, entries, link: "online", at: 100, ...extra });
const row = (c: ReturnType<typeof modelCatalog>, id: string) => c.models.find((m) => m.id === id)!;

describe("model catalog reachability", () => {
  it("marks kind and codingChat: Deepgram is speech and never a coding chat model", () => {
    const c = modelCatalog();
    expect(row(c, "nova-3")).toMatchObject({ provider: "deepgram", kind: "speech", codingChat: false });
    expect(row(c, "claude-sonnet-5-5")).toMatchObject({ kind: "chat", codingChat: true });
  });

  it("reaches a chat model by the provider's key slot, by subscription transport, and not by a Deepgram key", () => {
    const keyed = modelCatalog({ machine: "m1" }, [mach("m1", "box", [workerd([{ slot: "anthropic", present: true }])])]);
    expect(row(keyed, "claude-sonnet-5-5")).toMatchObject({ reachable: true });
    const sub = modelCatalog({ wolf: "alpha" }, [mach("m1", "box", [workerd([]), wolfd("alpha", "subscription")])]);
    expect(row(sub, "claude-sonnet-5-5")).toMatchObject({ reachable: true });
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
