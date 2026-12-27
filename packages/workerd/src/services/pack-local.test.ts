import { PackFileSchema } from "@wolfpack/protocol";
import { describe, expect, it } from "vitest";
import { reconcileKeys } from "./pack-keys.js";
import { parseLocal, worktreeOf } from "./pack-local.js";

const pack = PackFileSchema.parse({
  version: 1,
  revision: 3,
  pack: { id: "demo", name: "Demo pack", owner: "owner" },
  machines: { mac: { roles: ["worker"] }, other: { roles: ["worker"] } },
  keys: { anthropic: { machines: ["mac"] }, openai: { machines: ["mac", "other"] } },
  wolves: { alpha: { machine: "mac" } },
});

describe("local.yaml reader", () => {
  it("reads the protocol fields and the workerd-owned per-wolf worktree block", () => {
    const s = parseLocal("version: 1\nmachine: mac\nkeyRefs:\n  openai: key-file\nworktree:\n  alpha:\n    root: /work/trees\n    autosquash: true\n");
    expect(s.local.keyRefs).toEqual({ openai: "key-file" });
    expect(worktreeOf(s, "alpha")).toEqual({ root: "/work/trees", autosquash: true });
    expect(worktreeOf(s, "ranger")).toBeUndefined();
  });
});

describe("reconcileKeys", () => {
  const local = parseLocal("version: 1\nmachine: mac\nkeyRefs:\n  openai: key-file\n").local;
  const store = [
    { slot: "anthropic", present: true, masked: "sk-a…1234", source: "pack" as const },
    { slot: "openai", present: true, masked: "sk-o…5678", source: "pack" as const },
  ];

  it("local.yaml wins on a mismatch: a slot the pack expects but local.yaml does not name shows as absent in presence", () => {
    expect(reconcileKeys(store, pack, local)).toEqual([{ slot: "anthropic", present: false }, store[1]]);
  });

  it("passes presence through unchanged when local.yaml declares no keys or nothing mismatches", () => {
    expect(reconcileKeys(store, pack, parseLocal("version: 1\nmachine: mac\n").local)).toBe(store);
    const agree = parseLocal("version: 1\nmachine: mac\nkeyRefs:\n  anthropic: key-file\n  openai: key-file\n").local;
    expect(reconcileKeys(store, pack, agree)).toBe(store);
  });
});
