import type { LimitsPostBody, LimitsView } from "@wolfpack/protocol";
import { describe, expect, it } from "vitest";
import { findV1Route } from "@wolfpack/protocol";
import type {
  MachineCommandBody,
  ConsolePresenceBody,
  ContributionBody,
  ContributionRef,
  Focus,
  Health,
  KbCommitRef,
  KbMatchBody,
  KbMatchResult,
  NameRef,
  MachineCreateBody,
  MachineUpdateBody,
  PackDoc,
  PackEntry,
  PackPatchBody,
  PackPutBody,
  UsageRecordBody,
  UsageRow,
  UsageStats,
  LocalKeySetResult,
  LocalKeysList,
} from "./wire.js";

/** Placeholder wire types (wire.ts) must keep matching the route schemas they stand for: a sample typed as the placeholder must pass the route's strict schema. */
function accepts<T>(key: string, side: "body" | "response", sample: T): void {
  const [method, path] = key.split(" ") as [string, string];
  const schema = findV1Route(method, path)![side]!;
  expect(schema.safeParse(sample).success, `${key} ${side}`).toBe(true);
}

describe("placeholder wire types stay in step with the route schemas", () => {
  it("accepts a sample of each", () => {
    accepts<PackEntry<"machine">>("GET /v1/machines/:id", "response", { revision: 2, etag: '"e.2"', machine: { name: "m", link: "offline" } });
    accepts<Focus>("GET /v1/threads/:id/focus", "response", { workspace: null, itemId: "i" });
    accepts<Health>("GET /healthz", "response", { ok: true, version: "1", service: "hubd", host: "h", machine: "m", uptimeS: 1, lag: {}, hosts: [{}] });
    accepts<MachineUpdateBody>("PATCH /v1/machines/:id", "body", { roles: [], channel: "stable", notes: null });
    accepts<MachineCreateBody>("POST /v1/machines", "body", { name: "m", roles: ["worker"], channel: "main", address: "10.0.0.1", notes: "n" });
    accepts<MachineCommandBody>("POST /v1/machines/:id/commands", "body", { kind: "key.set", args: { slot: "anthropic" }, sealed: "v1.AAAA", id: "c-1" });
    accepts<{ keys: { name: string; set: boolean }[] }>("GET /v1/machines/:id/keys", "response", { keys: [{ name: "k", set: true }] });
    accepts<LocalKeysList>("GET /v1/keys", "response", {
      local: true,
      keys: [
        {
          slot: "anthropic",
          provider: "anthropic",
          name: "Anthropic",
          capabilities: ["chat"],
          keyUrl: "https://x",
          hint: "h",
          set: false,
          source: "none",
          needed: true,
          uses: { chat: false },
        },
      ],
    });
    accepts<LocalKeySetResult>("PUT /v1/keys/:slot", "response", { ok: true, slot: "anthropic", set: false }); // a uses-only save on a pack with no key
    accepts<LocalKeySetResult>("PUT /v1/keys/:slot", "response", { ok: false, kind: "rejected", reason: "r" });
    accepts<{ name: string; machine: string }>("POST /v1/wolves", "body", { name: "w", machine: "m" });
    accepts<{ lines: { kind: "decision" | "change" | "finding" | "problem"; text: string }[] }>("POST /v1/work/:id/record", "body", {
      lines: [{ at: "2026-12-01T10:00:00.000Z", src: "ranger", kind: "change", text: "x", ids: ["obs-1"] }],
    });
    accepts<{ reason?: string }>("POST /v1/work/requests/:rid/reject", "body", { reason: "no" });
    accepts<PackDoc>("GET /v1/pack", "response", { revision: 3, etag: '"e.3"', pack: {} });
    accepts<PackPutBody>("PUT /v1/pack", "body", { pack: {} });
    accepts<PackPatchBody>("PATCH /v1/pack", "body", { patch: {} });
    accepts<ConsolePresenceBody>("PUT /v1/presence/consoles/:id", "body", { machine: "alpha", version: "0.1.2" });
    accepts<KbCommitRef>("GET /v1/kb/commits", "response", {
      items: [
        {
          commit: "alpha:1",
          domain: "alpha",
          at: "2026-12-01T10:00:00.000Z",
          message: "m",
          revisions: { from: 1, to: 1 },
          files: [{ path: "entries/a.md", op: "create" }],
        },
      ],
      next: null,
    } as { items: KbCommitRef[]; next: null });
    accepts<KbMatchBody>("POST /v1/kb/match", "body", { text: "t", domain: "d" });
    accepts<KbMatchResult>("POST /v1/kb/match", "response", { matches: [{ id: "e", score: 1 }] });
    accepts<ContributionBody>("POST /v1/contributions", "body", {
      from: "ranger",
      denTopicId: "alpha",
      change: "create",
      contentHash: "h",
      prevHash: null,
      domainHint: "demo",
      summary: "s",
      submitted: "2026-12-01 10:00",
      body: "b",
    });
    accepts<{ items: ContributionRef[]; next: null }>("GET /v1/contributions", "response", { items: [{ id: "i", workspace: "w" }], next: null });
    accepts<{ items: UsageRow[]; next: null }>("GET /v1/usage", "response", {
      items: [
        {
          day: "2026-12-01",
          machine: "alpha",
          wolf: "ranger",
          step: "chat",
          calls: 2,
          input: 3,
          output: 4,
          cacheRead: 0,
          cacheWrite: 0,
          apiUsd: 0,
          notionalUsd: 1.5,
          otherUsd: 0,
          unpriced: 0,
        },
      ],
      next: null,
    });
    accepts<UsageStats>("GET /v1/usage/stats", "response", {
      by: "wolf",
      groups: [{ key: "ranger", calls: 2, input: 3, output: 4, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 }],
      total: { calls: 2, input: 3, output: 4, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 },
    });
    accepts<UsageRecordBody>("POST /v1/usage", "body", {
      machine: "alpha",
      day: "2026-12-01",
      rows: [
        { wolf: "ranger", step: "chat", calls: 2, input: 3, output: 4, cacheRead: 0, cacheWrite: 0, apiUsd: 0, notionalUsd: 1.5, otherUsd: 0, unpriced: 0 },
      ],
    });
    const reading = { provider: "acme", providerLabel: "Acme", plan: null, status: "ok" as const, readAt: "2026-12-01T00:00:00Z", limits: [] };
    accepts<LimitsView>("GET /v1/limits", "response", { entries: [{ key: "acme#1", ...reading }] });
    accepts<LimitsPostBody>("POST /v1/limits", "body", { machine: "alpha", readings: [{ account: "a1", ...reading }] });
    accepts<{ workspace: string; itemId: string }>("PUT /v1/threads/:id/focus", "body", { workspace: "w", itemId: "i" });
  });
});
