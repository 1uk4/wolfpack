/**
 * Dev-only invented data for checking the Usage page: localStorage "wolfpack.dev.usageDemo" = "now" (one provider), "many" (several),
 * "unavailable", "empty" (no provider) or "error" (the limits request fails). Nothing is sent to the hub. Inert in production builds.
 */
import type { LimitEntry } from "@wolfpack/protocol";
import type { Api } from "../../shared/sdk";

const MODES = ["now", "many", "unavailable", "empty", "error"] as const;
type Mode = (typeof MODES)[number];

export function usageDemo(): Mode | null {
  if (process.env.NODE_ENV === "production") return null;
  try {
    const v = globalThis.localStorage?.getItem("wolfpack.dev.usageDemo");
    return MODES.find((m) => m === v) ?? null;
  } catch {
    return null;
  }
}

const HOUR = 36e5;
const from = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const limit = (label: string, used: number | null, window: number, left: number) => ({
  id: label,
  label,
  usedPercent: used,
  startsAt: used === null ? null : from(left - window),
  resetsAt: used === null ? null : from(left),
});
const provider = (name: string, limits: LimitEntry["limits"], status: LimitEntry["status"] = "ok"): LimitEntry => ({
  key: name,
  provider: name,
  providerLabel: name,
  plan: null,
  status,
  readAt: from(-0.5),
  limits,
});

function entries(mode: Mode): LimitEntry[] {
  const one = provider("Acme AI", [limit("Weekly", 25, 168, 56), limit("Model weekly", 0, 168, 56)]);
  if (mode === "empty") return [];
  if (mode === "unavailable") return [provider("Acme AI", [], "unavailable")];
  if (mode !== "many") return [one];
  return [
    one,
    provider("Northwind", [limit("5-hour", 80, 5, 2), limit("Weekly", 40, 168, 72), limit("Monthly", 20, 720, 48)]),
    provider("Globex", [limit("Daily", 92, 24, 17)]),
    provider("Initech", [limit("Monthly", null, 720, 0)]),
  ];
}

const WOLVES: [string, number][] = [
  ["atlas", 52],
  ["birch", 24],
  ["cedar", 12],
  ["dune", 8],
  ["elm", 3],
  ["fern", 1],
];
const STEPS: [string, number][] = [
  ["chat", 62],
  ["subagent", 32],
  ["consolidate", 5],
  ["other", 1],
];
const MODELS: [string, number][] = [
  ["large-2", 55],
  ["medium-2", 38],
  ["small-1", 7],
];
const PROJECTS: [string, number][] = [
  ["Search rebuild", 30],
  ["Mobile layout", 16],
  ["Importer", 10],
  ["Release notes", 8],
  ["", 6],
  ["Alerts", 5],
  ["(none)", 25],
];

function days() {
  return Array.from({ length: 87 }, (_, i) => ({
    key: from((i - 86) * 24).slice(0, 10),
    value: i % 23 === 7 ? 0 : 20 + ((i * 73) % 211) + (i % 31 === 11 ? 300 : 0),
  }));
}

const measures = (value: number, lean = 1) => {
  const units = value * 25 * lean;
  return {
    calls: Math.round(value * 25),
    input: units * 900,
    output: units * 300,
    cacheRead: units * 40_000,
    cacheWrite: units * 2000,
    apiUsd: value * 0.05,
    notionalUsd: value * 0.95,
    otherUsd: 0,
    unpriced: 0,
  };
};

function stats(by: string, since?: string) {
  const inRange = days().filter((d) => !since || d.key >= since);
  const total = inRange.reduce((a, d) => a + d.value, 0);
  const share = (list: [string, number][]) => {
    const lean = (i: number) => 1 + (i % 2) * 3;
    const mean = list.reduce((a, [, pc], i) => a + pc * lean(i), 0) / 100;
    return list.map(([key, pc], i) => ({ key, ...measures((total * pc) / 100, lean(i) / mean) }));
  };
  const groups =
    by === "day"
      ? inRange.map((d) => ({ key: d.key, ...measures(d.value) }))
      : by === "project"
        ? share(PROJECTS).map((g, i) => ({ ...g, key: g.key === "(none)" ? g.key : `project-${i}`, title: g.key || null }))
        : share(by === "wolf" ? WOLVES : by === "step" ? STEPS : MODELS);
  return { by, groups, total: measures(total) };
}

export function demoApi(mode: Mode): Api {
  return {
    usage: {
      stats: async (a: { query: { by: string; since?: string } }) => stats(a.query.by, a.query.since),
      limits: async () => {
        if (mode === "error") throw new Error("demo: limits failed");
        return { entries: entries(mode) };
      },
    },
    wolves: { list: async () => ({ items: WOLVES.map(([name]) => ({ id: name, name })) }) },
  } as unknown as Api;
}
