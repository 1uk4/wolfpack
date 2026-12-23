import assert from "node:assert/strict";
import { test } from "node:test";
import { canEditPrompt, estimateTokens, flowLanes, isMissingRoute, modelName, modelRows, nodeOpens, orderParts } from "./system-map.ts";

const map = {
  id: "m",
  title: "M",
  summary: "s",
  triggers: [{ id: "tick", kind: "schedule" as const, label: "Every 12h", description: "per wolf.yaml" }],
  actors: [{ id: "wolf", kind: "wolf" as const, label: "Wolf" }],
  modelCalls: [{ id: "call", label: "Call", step: "x", tier: "smart", promptIds: ["memory.consolidate-a"] }],
  codeSteps: [{ id: "code", label: "Code", codeRef: "a.ts:1" }],
  stores: [{ id: "den", kind: "den" as const, label: "Den" }],
  edges: [],
};

test("assigns triggers, actors and code steps, model calls and stores to four lanes in order", () => {
  const lanes = flowLanes(map);
  assert.deepEqual(
    lanes.map((l) => l.title),
    ["Trigger", "Agents & services", "Model", "Results & stores"],
  );
  assert.deepEqual(
    lanes.map((l) => l.nodes.map((n) => n.id)),
    [["tick"], ["wolf", "code"], ["call"], ["den"]],
  );
});

const two = {
  ...map,
  triggers: [
    { id: "t1", kind: "event" as const, label: "A", description: "" },
    { id: "t2", kind: "event" as const, label: "B", description: "" },
  ],
  actors: [
    { id: "a1", kind: "wolf" as const, label: "A1" },
    { id: "a2", kind: "wolf" as const, label: "A2" },
  ],
  modelCalls: [
    { id: "m1", label: "M1", step: "x", tier: "fast", promptIds: [] },
    { id: "m2", label: "M2", step: "x", tier: "smart", promptIds: [] },
  ],
  codeSteps: [],
  stores: [
    { id: "s1", kind: "den" as const, label: "S1" },
    { id: "s2", kind: "den" as const, label: "S2" },
  ],
  edges: [
    { from: "t2", to: "a2", label: "triggers" as const, crosses: "" },
    { from: "a2", to: "m2", label: "sends" as const, crosses: "" },
    { from: "m2", to: "s2", label: "returns" as const, crosses: "" },
    { from: "t1", to: "a1", label: "triggers" as const, crosses: "" },
    { from: "a1", to: "m1", label: "sends" as const, crosses: "" },
    { from: "m1", to: "s1", label: "returns" as const, crosses: "" },
    { from: "s1", to: "m2", label: "reads" as const, crosses: "" },
  ],
};

test("puts each trigger's chain in its own row band when nodes have no row", () => {
  const rowOf = Object.fromEntries(
    flowLanes(two)
      .flatMap((l) => l.nodes)
      .map((n) => [n.id, n.row]),
  );
  assert.deepEqual(rowOf, { t1: 0, a1: 0, m1: 0, s1: 0, t2: 1, a2: 1, m2: 1, s2: 1 });
});

test("keeps a trigger's hand-authored row for its chain and puts the next chain below it", () => {
  const hinted = { ...two, triggers: [{ ...two.triggers[0]!, row: 3 }, two.triggers[1]!] };
  const rowOf = Object.fromEntries(
    flowLanes(hinted)
      .flatMap((l) => l.nodes)
      .map((n) => [n.id, n.row]),
  );
  assert.deepEqual([rowOf.t1, rowOf.a1, rowOf.m1, rowOf.t2, rowOf.a2], [3, 3, 3, 4, 4]);
});

test("calls a 404 or no-route answer a missing route, and other errors not", () => {
  assert.equal(isMissingRoute({ status: 404, message: "x" }), true);
  assert.equal(isMissingRoute({ message: "no route /v1/wolves/example/system-maps" }), true);
  assert.equal(isMissingRoute({ status: 500, message: "boom" }), false);
  assert.equal(isMissingRoute(null), false);
});

test("lists one models row per model call with prompt tokens from the catalog", () => {
  const rows = modelRows(
    [{ ...two, id: "mm", title: "Mm" }],
    [
      { id: "p1", text: "a".repeat(40) },
      { id: "p2", text: "b".repeat(8) },
    ],
  );
  assert.deepEqual(
    rows.map((r) => [r.map, r.step, r.tier, r.tokens]),
    [
      ["Mm", "M1", "fast", null],
      ["Mm", "M2", "smart", null],
    ],
  );
  const withP = [{ ...two, id: "mm", title: "Mm", modelCalls: [{ id: "m1", label: "M1", step: "x", tier: "fast", promptIds: ["p1", "p2"] }] }];
  assert.equal(
    modelRows(withP, [
      { id: "p1", text: "a".repeat(40) },
      { id: "p2", text: "b".repeat(8) },
    ])[0]!.tokens,
    12,
  );
});

test("estimates tokens as chars/4, rounded up", () => {
  assert.equal(estimateTokens("a".repeat(401)), 101);
  assert.equal(estimateTokens(""), 0);
});

test("allows editing only memory.consolidate-* prompts", () => {
  assert.equal(canEditPrompt("memory.consolidate-append"), true);
  assert.equal(canEditPrompt("memory.observe"), false);
  assert.equal(canEditPrompt("kb.memory.consolidate-x"), false);
});

test("orders parts by fixed kind order and drops kinds that do not exist", () => {
  const parts = [
    { kind: "output" as const, marker: "o", start: 50, end: 60 },
    { kind: "role" as const, marker: "r", start: 0, end: 10 },
    { kind: "rules" as const, marker: "u", start: 20, end: 30 },
  ];
  assert.deepEqual(
    orderParts(parts).map((p) => p.kind),
    ["role", "rules", "output"],
  );
  assert.deepEqual(orderParts(undefined), []);
});

test("modelName shows a short model name with the tier, and the tier alone without a resolved model", () => {
  assert.equal(modelName("smart", { smart: "claude-opus-4-7" }), "Opus · smart");
  assert.equal(modelName("fast", { fast: "claude-haiku-4-5-20251001" }), "Haiku · fast");
  assert.equal(modelName("main", { main: "gpt-5.1" }), "gpt-5.1 · main");
  assert.equal(modelName("fast", undefined), "fast");
  assert.equal(modelName("fast", { smart: "claude-opus-4-7" }), "fast");
});

test("shows the bundled core maps with no route answer, and a failed route changes nothing", async () => {
  const { CORE_SYSTEM_MAPS } = await import("@wolfpack/protocol");
  const { mapsToShow } = await import("./system-map.ts");
  const ids = (x: { id: string }[]) => x.map((m) => m.id);
  assert.deepEqual(ids(mapsToShow(undefined)), ["memory", "kb-curator", "turn-assembly", "sub-agents", "work-items", "crawl", "voice"]);
  assert.deepEqual(ids(mapsToShow([])), ids(mapsToShow(undefined)));
  const plugin = { ...map, id: "plug", title: "Plug" };
  assert.deepEqual(ids(mapsToShow([{ ...CORE_SYSTEM_MAPS[0]!, title: "Dup" }, plugin])).slice(-2), ["voice", "plug"]);
  assert.equal(mapsToShow([{ ...CORE_SYSTEM_MAPS[0]!, title: "Dup" }])[0]!.title, CORE_SYSTEM_MAPS[0]!.title);
});

test("diffs an edited prompt line by line", async () => {
  const { lineDiff } = await import("../../../shared/ui/line-diff.ts");
  assert.deepEqual(lineDiff("a\nb\nc", "a\nB\nc\nd"), [
    { kind: "same", text: "a" },
    { kind: "del", text: "b" },
    { kind: "add", text: "B" },
    { kind: "same", text: "c" },
    { kind: "add", text: "d" },
  ]);
});

test("nodeOpens: actor and code nodes are buttons only when a prompt row matches; model nodes always, even while prompts load", () => {
  const node = (kind: "actor" | "code" | "model" | "trigger" | "store", id: string) => ({ id, kind, label: id, sub: "", lane: 1, row: 0 });
  const ids = ["identity", "memory.consolidate-a"];
  assert.equal(nodeOpens(node("actor", "identity"), ids), true);
  assert.equal(nodeOpens(node("actor", "wolf-thread"), ids), false);
  assert.equal(nodeOpens(node("code", "wolf-thread"), ids), false);
  assert.equal(nodeOpens(node("actor", "identity"), null), false);
  assert.equal(nodeOpens(node("model", "call"), null), true);
  assert.equal(nodeOpens(node("model", "call"), ids), true);
  assert.equal(nodeOpens(node("store", "identity"), ids), false);
  assert.equal(nodeOpens(node("trigger", "identity"), ids), false);
});

test("the KB curator map is two flows: two triggers, two row bands, three only-if edges, no model-to-model sends", async () => {
  const { CORE_SYSTEM_MAPS, SystemMapEdgeSchema } = await import("@wolfpack/protocol");
  const { edgeText } = await import("./edge-text.ts");
  const cur = CORE_SYSTEM_MAPS.find((m) => m.id === "kb-curator")!;
  assert.equal(cur.triggers.length, 2);
  assert.equal(
    new Set(
      flowLanes(cur)
        .flatMap((l) => l.nodes)
        .filter((n) => n.kind === "trigger")
        .map((n) => n.row),
    ).size,
    2,
  );
  assert.deepEqual(
    cur.edges.filter((e) => e.when).map((e) => `${e.from}>${e.to}: ${edgeText(cur, e)}`),
    ["place>section-pick: only if no confident section", "match-subject>confirm-subject: only if borderline match", "label>split: only if section too large"],
  );
  const models = new Set(cur.modelCalls.map((c) => c.id));
  assert.deepEqual(
    cur.edges.filter((e) => models.has(e.from) && models.has(e.to) && e.label === "sends"),
    [],
  );
  assert.equal(SystemMapEdgeSchema.parse({ from: "a", to: "b", label: "then", crosses: "x" }).when, undefined);
  assert.equal(SystemMapEdgeSchema.parse({ from: "a", to: "b", label: "then", crosses: "x", when: "w" }).when, "w");
});

test("every KB curator model step names a prompt the hub serves", async () => {
  const { CORE_SYSTEM_MAPS } = await import("@wolfpack/protocol");
  const hubIds = [
    "sweep.produce",
    "sweep.section-pick",
    "sweep.match-subject",
    "sweep.confirm-subject",
    "sweep.section-summary",
    "sweep.label-section",
    "sweep.split-section",
  ];
  const cur = CORE_SYSTEM_MAPS.find((m) => m.id === "kb-curator")!;
  assert.deepEqual(
    cur.modelCalls.map((c) => c.promptIds),
    [
      ["sweep.section-pick"],
      ["sweep.match-subject"],
      ["sweep.confirm-subject"],
      ["sweep.produce"],
      ["sweep.section-summary"],
      ["sweep.label-section"],
      ["sweep.split-section"],
    ],
  );
  for (const c of cur.modelCalls) for (const id of c.promptIds) assert.ok(hubIds.includes(id), id);
});
