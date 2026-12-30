import type { LimitReading } from "@wolfpack/protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createLimitsPoster } from "./limits-poster.js";

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const reading: LimitReading = { provider: "acme", providerLabel: "Acme", plan: null, status: "ok", readAt: "2030-01-01T00:00:00.000Z", limits: [] };

function rig(wolves: Record<string, LimitReading[] | Error>, o: { enabled?: boolean; hubError?: Error } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "limits-poster-"));
  temps.push(dir);
  const posts: unknown[] = [];
  const logs: string[] = [];
  const make = () =>
    createLimitsPoster({
      machine: "alpha",
      wolves: {
        names: () => Object.keys(wolves),
        limits: async (n) => {
          const a = wolves[n]!;
          if (a instanceof Error) throw a;
          return a;
        },
      },
      postLimits: async (body) => {
        if (o.hubError) throw o.hubError;
        posts.push(body);
      },
      enabled: async () => o.enabled ?? true,
      stateFile: join(dir, "limits-posted.json"),
      log: (l) => logs.push(l),
    });
  return { posts, logs, make, poster: make() };
}

it("posts the readings of every wolf that answered, leaving out one that did not", async () => {
  const second = { ...reading, provider: "bolt", providerLabel: "Bolt" };
  const r = rig({ a: [reading], b: new Error("offline"), c: [second] });
  await r.poster.tick();
  expect(r.posts).toEqual([{ machine: "alpha", readings: [reading, second] }]);
});

it("posts nothing when no wolf answered, so the hub keeps what it has", async () => {
  const wolves: Record<string, LimitReading[] | Error> = { a: [reading] };
  const r = rig(wolves);
  await r.poster.tick();
  wolves.a = new Error("offline");
  await r.poster.tick();
  expect(r.posts).toHaveLength(1);
});

it("posts nothing on a machine without any limits hook, and an empty list once after it had some, across restarts", async () => {
  const wolves: Record<string, LimitReading[]> = { a: [] };
  const r = rig(wolves);
  await r.poster.tick();
  expect(r.posts).toEqual([]);
  wolves.a = [reading];
  await r.poster.tick();
  wolves.a = [];
  const restarted = r.make();
  await restarted.tick();
  await restarted.tick();
  expect(r.posts.slice(1)).toEqual([{ machine: "alpha", readings: [] }]);
});

it("posts nothing when hub summaries are off", async () => {
  const r = rig({ a: [reading] }, { enabled: false });
  await r.poster.tick();
  expect(r.posts).toEqual([]);
});

it("logs once that an older hub has no limits route, and carries on", async () => {
  const r = rig({ a: [reading] }, { hubError: Object.assign(new Error("no route"), { status: 404 }) });
  await r.poster.tick();
  await r.poster.tick();
  expect(r.logs).toHaveLength(1);
});

it("sends one reading per provider, account and status, the newest, and never more than the hub takes", async () => {
  const at = (h: number, o: Partial<LimitReading> = {}): LimitReading => ({ ...reading, readAt: `2030-01-01T0${h}:00:00.000Z`, ...o });
  const many = Array.from({ length: 40 }, (_, i) => at(1, { provider: `p${i}`, status: "unavailable" }));
  const r = rig({ a: [...many, at(1)], b: [at(3), at(2)], c: [at(4, { status: "unavailable" })] });
  await r.poster.tick();
  const { readings } = r.posts[0] as { readings: LimitReading[] };
  expect(readings).toHaveLength(32);
  expect(readings.filter((x) => x.provider === "acme")).toEqual([at(3), at(4, { status: "unavailable" })]);
});

it("keeps sending an offline wolf's last readings, unchanged, until the wolf is removed", async () => {
  const wolves: Record<string, LimitReading[] | Error> = { a: [reading], b: [] };
  const r = rig(wolves);
  await r.poster.tick();
  wolves.a = new Error("offline");
  await r.poster.tick();
  delete wolves.a;
  await r.poster.tick();
  expect(r.posts.slice(1)).toEqual([
    { machine: "alpha", readings: [reading] },
    { machine: "alpha", readings: [] },
  ]);
});

it("after a restart, clears nothing while a wolf it knows nothing about is not answering", async () => {
  const wolves: Record<string, LimitReading[] | Error> = { a: [reading], b: [] };
  const r = rig(wolves);
  await r.poster.tick();
  wolves.a = new Error("offline");
  const restarted = r.make();
  await restarted.tick();
  wolves.b = [{ ...reading, provider: "bolt", status: "unavailable" }];
  await restarted.tick();
  expect(r.posts).toHaveLength(1);
  wolves.b = [{ ...reading, provider: "bolt" }];
  await restarted.tick();
  expect(r.posts.slice(1)).toEqual([{ machine: "alpha", readings: [{ ...reading, provider: "bolt" }] }]);
});
