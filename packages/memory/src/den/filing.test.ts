import { describe, expect, it } from "vitest";
import { placeFor } from "./filing.js";
import type { Observation } from "../ledger/types.js";

const ob = (o: Partial<Observation> = {}): Observation => ({ timestamp: "2026-12-03T10:00:00Z", content: "x", tokenCount: 1, ...o });
const ws = (workspace: string): Observation => ob({ focus: { workspace } });

describe("placeFor", () => {
  it("files one focus workspace to that workspace", () => {
    expect(placeFor([ws("A"), ws("A")])).toEqual({ kind: "workspace", workspace: "A" });
  });
  it("files empty or any unfocused source to the inbox, or keeps the existing place", () => {
    expect(placeFor([])).toEqual({ kind: "inbox" });
    expect(placeFor([ws("A"), ob()])).toEqual({ kind: "inbox" });
    expect(placeFor([ob()], { kind: "workspace", workspace: "B" })).toEqual({ kind: "workspace", workspace: "B" });
  });
  it("files all-pack sources to pack", () => {
    expect(placeFor([ob({ domain: "pack" }), ob({ domain: "pack", focus: { workspace: "A" } })])).toEqual({ kind: "pack" });
  });
  it("files mixed workspaces or an invalid workspace name to the inbox", () => {
    expect(placeFor([ws("A"), ws("B")])).toEqual({ kind: "inbox" });
    expect(placeFor([ws("memory")])).toEqual({ kind: "inbox" });
  });
  it("never moves a workspace topic to pack, nor a pack topic to a workspace", () => {
    const pk = [ob({ domain: "pack" })];
    expect(placeFor(pk, { kind: "workspace", workspace: "B" })).toEqual({ kind: "workspace", workspace: "B" });
    expect(placeFor(pk, { kind: "inbox" })).toEqual({ kind: "pack" });
    expect(placeFor([ws("A")], { kind: "pack" })).toEqual({ kind: "pack" });
  });
  it("never moves an existing workspace placement; inbox moves to the workspace", () => {
    expect(placeFor([ws("A")], { kind: "workspace", workspace: "B" })).toEqual({ kind: "workspace", workspace: "B" });
    expect(placeFor([ws("A")], { kind: "inbox" })).toEqual({ kind: "workspace", workspace: "A" });
  });
});
