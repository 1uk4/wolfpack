import { describe, expect, it } from "vitest";
import { findV1Route } from "@wolfpack/protocol";
import type { ConsolePresenceBody, ContributionBody, ContributionRef, Focus, Health, KbCommitRef, KbMatchBody, KbMatchResult, NameRef, MachineUpdateBody, PackDoc, PackEntry, PackPatchBody, PackPutBody, Rev, UpdatesView, UsageRecordBody, UsageRow, UsageStats } from "./wire.js";

/** Placeholder wire types (wire.ts) must keep matching the route schemas they stand for: a sample typed as the placeholder must pass the route's strict schema. */
function accepts<T>(key: string, side: "body" | "response", sample: T): void {
  const [method, path] = key.split(" ") as [string, string];
  const schema = findV1Route(method, path)![side]!;
  expect(schema.safeParse(sample).success, `${key} ${side}`).toBe(true);
}

describe("placeholder wire types stay in step with the route schemas", () => {
  it("accepts a sample of each", () => {
    accepts<PackEntry<"machine">>("GET /v1/machines/:id", "response", { revision: 2, etag: "\"e.2\"", machine: { name: "m", link: "offline" } });
    accepts<Rev>("PUT /v1/workspaces/:id/shape", "response", { revision: "r" });
    accepts<Focus>("GET /v1/threads/:id/focus", "response", { workspace: null, itemId: "i" });
    accepts<Health>("GET /healthz", "response", { ok: true, version: "1", service: "hubd", host: "h", machine: "m", uptimeS: 1, lag: {}, hosts: [{}] });
    accepts<{ name: string }>("POST /v1/machines", "body", { name: "m" });
    accepts<MachineUpdateBody>("PATCH /v1/machines/:id", "body", { roles: [], channel: "stable", notes: null });
    accepts<{ command: string; args?: Record<string, unknown> }>("POST /v1/machines/:id/commands", "body", { command: "c", args: {} });
    accepts<{ keys: { name: string; set: boolean }[] }>("GET /v1/machines/:id/keys", "response", { keys: [{ name: "k", set: true }] });
    accepts<{ name: string; machine: string }>("POST /v1/wolves", "body", { name: "w", machine: "m" });
    accepts<{ settings: Record<string, unknown> }>("PATCH /v1/workspaces/:id", "body", { settings: {} });
    accepts<{ shape: Record<string, unknown> }>("PUT /v1/workspaces/:id/shape", "body", { shape: {} });
    accepts<{ lines: { kind: "decision" | "change" | "finding" | "problem"; text: string }[] }>("POST /v1/work/:id/record", "body", { lines: [{ kind: "change", text: "x" }] });
    accepts<{ reason?: string }>("POST /v1/work/requests/:rid/reject", "body", { reason: "no" });
    accepts<PackDoc>("GET /v1/pack", "response", { revision: 3, etag: "\"e.3\"", pack: {} });
    accepts<PackPutBody>("PUT /v1/pack", "body", { pack: {} });
    accepts<PackPatchBody>("PATCH /v1/pack", "body", { patch: {} });
    accepts<ConsolePresenceBody>("PUT /v1/presence/consoles/:id", "body", { machine: "alpha", version: "0.1.2" });
    accepts<KbCommitRef>("GET /v1/kb/commits", "response", { items: [{ commit: "alpha:1", domain: "alpha", at: "2026-12-01T10:00:00.000Z", message: "m", revisions: { from: 1, to: 1 }, files: [{ path: "entries/a.md", op: "create" }] }], next: null } as { items: KbCommitRef[]; next: null });
    accepts<KbMatchBody>("POST /v1/kb/match", "body", { text: "t", domain: "d" });
    accepts<KbMatchResult>("POST /v1/kb/match", "response", { matches: [{ id: "e", score: 1 }] });
    accepts<ContributionBody>("POST /v1/contributions", "body", { workspace: "w", kind: "k", text: "t" });
    accepts<{ items: ContributionRef[]; next: null }>("GET /v1/contributions", "response", { items: [{ id: "i", workspace: "w" }], next: null });
    accepts<{ items: UsageRow[]; next: null }>("GET /v1/usage", "response", { items: [{ day: "2026-12-01", machine: "alpha", wolf: "ranger", step: "chat", calls: 2, input: 3, output: 4, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 }], next: null });
    accepts<UsageStats>("GET /v1/usage/stats", "response", { by: "wolf", groups: [{ key: "ranger", calls: 2, input: 3, output: 4, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 }], total: { calls: 2, input: 3, output: 4, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 } });
    accepts<UsageRecordBody>("POST /v1/usage", "body", { machine: "alpha", day: "2026-12-01", rows: [{ wolf: "ranger", step: "chat", calls: 2, input: 3, output: 4, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 }] });
    accepts<UpdatesView>("GET /v1/updates", "response", { channel: "stable", components: [{ name: "hubd", current: "1", available: null }] });
    accepts<{ name: string; mime: string; dataBase64: string }>("POST /v1/attachments", "body", { name: "a", mime: "image/png", dataBase64: "AA" });
    accepts<{ workspace: string; itemId: string }>("PUT /v1/threads/:id/focus", "body", { workspace: "w", itemId: "i" });
  });
});
