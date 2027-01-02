/**
 * The Prompts page layout as data: one dependency graph per system (buildGraphs). The page is only a renderer of this. Ids the
 * layout does not know get their own node under an "Other" node, so a new prompt never vanishes. Pure: no DOM, no fetch.
 */

export interface FlowRow {
  id: string;
  group: string;
  label: string;
  editable: boolean;
  text: string;
  /** Where it is defined; a tool's is `extension <name>` (the Tools graph groups by it). */
  file?: string;
}

/** The order composeProjectContext (packages/wolfd/src/wolfd/context/context.ts) adds the system-prompt blocks. A block it did not add for this wolf is simply absent. */
const SYSTEM_ORDER = [
  "system.header",
  "system.identity",
  "system.orchestrator",
  "system.agents-md",
  "system.claude-md",
  "system.skills",
  "system.structured-output",
  "system.ending-turn",
] as const;

/** The editable entry behind a composed block. (system.structured-output is edited on its own settings-backed card, which is the block's own card.) */
const EDITED_IN: Readonly<Record<string, string>> = { "system.identity": "identity", "system.orchestrator": "orchestrator-rules" };

/** The background-job prompts the layout knows; any other pipeline.* id falls into Other. */
const BACKGROUND_IDS = new Set([
  "pipeline.clarity-block",
  "pipeline.observer",
  "pipeline.observer-user",
  "memory.consolidate-system",
  "memory.consolidate-user",
  "pipeline.consolidate",
  "pipeline.consolidate-user",
  "pipeline.pack-digest",
  "pipeline.crawl-observer",
  "pipeline.crawl-observer-user",
  "pipeline.crawl-consolidate",
  "pipeline.crawl-consolidate-user",
  "pipeline.crawl-journey",
  "pipeline.crawl-journey-user",
  "pipeline.distill",
  "pipeline.distill-graduation",
  "pipeline.distill-graduation-standing",
  "pipeline.work-record",
  "pipeline.task-summary",
]);

const STAGES = ["idea", "plan", "feasibility", "approved", "in_build", "shipped", "live"];

/** The `standards:` names in a profile's frontmatter, in order. */
export function standardsOf(profileText: string): string[] {
  const fm = profileText.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  const line = fm.split("\n").find((l) => /^standards:/.test(l));
  return line
    ? line
        .slice("standards:".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
}

interface TreeItem {
  id: string;
  /** The editable row this composed block is edited in (rendered under the block). */
  editedIn?: string;
}
interface Subagent {
  id: string;
  /** Standard row ids the profile's frontmatter names (those that exist). */
  reads: string[];
  /** The standards whose card is rendered under this profile (the first profile that reads it). */
  cards: string[];
}
export interface TreeNode {
  key: string;
  title: string;
  note?: string;
  collapsed?: boolean;
  items: TreeItem[];
  subagents?: Subagent[];
}

export function buildTree(allRows: FlowRow[]): TreeNode[] {
  const rows = allRows;
  const ids = new Set(rows.map((r) => r.id));
  const placed = new Set<string>();
  const take = (id: string): boolean => (ids.has(id) && !placed.has(id) ? (placed.add(id), true) : false);
  const takeAll = (pred: (id: string) => boolean): TreeItem[] => rows.filter((r) => pred(r.id) && take(r.id)).map((r) => ({ id: r.id }));

  // System prompt: the composed blocks in order; an editable source with no composed block (no identity file) still gets its place.
  const system: TreeItem[] = [];
  for (const b of SYSTEM_ORDER) {
    const src = EDITED_IN[b];
    if (take(b)) system.push({ id: b, ...(src && take(src) ? { editedIn: src } : {}) });
    else if (src && take(src)) system.push({ id: src });
  }
  for (const r of rows) if (r.id.startsWith("system.") && take(r.id)) system.push({ id: r.id });

  const tools = takeAll((id) => id.startsWith("tool."));
  const work: TreeItem[] = [];
  for (const id of ["pipeline.active-work-header", "pipeline.success-criteria-line", ...STAGES.map((s) => `pipeline.stage-context.${s}`)])
    if (take(id)) work.push({ id });
  work.push(...takeAll((id) => id.startsWith("pipeline.stage-context.")));

  const standardRows = rows.filter((r) => r.id.startsWith("standard."));
  const subagents: Subagent[] = rows
    .filter((r) => r.id.startsWith("agent."))
    .map((p) => {
      const reads = standardsOf(p.text)
        .map((n) => `standard.${n}`)
        .filter((id) => standardRows.some((s) => s.id === id));
      take(p.id);
      return { id: p.id, reads, cards: reads.filter(take) };
    });
  const unread = takeAll((id) => id.startsWith("standard."));

  const compaction = takeAll((id) => id.startsWith("compaction."));
  const background = takeAll((id) => BACKGROUND_IDS.has(id));
  const creation = takeAll((id) => ["new-work", "grilling", "to-spec", "to-tickets"].includes(id));
  const other = rows.filter((r) => !placed.has(r.id)).map((r) => ({ id: r.id }));

  const nodes: TreeNode[] = [
    {
      key: "system",
      title: "System prompt, built at start-up",
      note: "In the order wolfd composes it. Optional blocks (project AGENTS.md / CLAUDE.md, skills) appear only when the wolf has them.",
      items: system,
    },
    { key: "tools", title: `Tools offered (${tools.length})`, collapsed: true, items: tools },
    { key: "work", title: "Injected when bound to a work item", note: "Active-work header, then success criteria, then the stage context.", items: work },
    { key: "creation", title: "Work-creation skill (new-work)", note: "Read by the main wolf when it creates work.", items: creation },
    {
      key: "subagents",
      title: "Subagents",
      note: "Each profile with the standards its frontmatter names. Standards no profile names are listed last.",
      items: unread,
      subagents,
    },
    { key: "compaction", title: "Thread compaction (pi-durable)", items: compaction },
    {
      key: "background",
      title: "Background jobs (run by the wolf, outside the model's turn)",
      note: "Memory, promotion and crawl prompts; see the Flows view for their order.",
      collapsed: true,
      items: background,
    },
  ];
  if (other.length) nodes.push({ key: "other", title: "Other", items: other });
  return nodes.filter((n) => n.key === "other" || n.items.length > 0 || (n.subagents?.length ?? 0) > 0);
}

export type Host = "wolf" | "hub" | "wolfd-pi-durable";
interface FlowStep {
  n: number;
  title: string;
  host: Host;
  /** Prompt ids shown together (system prompt, then user template). Hub rows are `hub:<id>`. */
  ids: string[];
  note?: string;
  /** Shown above the step where the flow leaves the wolf's host. */
  crossing?: string;
  /** The step needs the hub and it is not connected. */
  hubMissing?: boolean;
}
interface Flow {
  key: string;
  title: string;
  steps: FlowStep[];
}

export const HOST_LABEL: Record<Host, string> = { wolf: "wolf", hub: "hub", "wolfd-pi-durable": "wolfd (pi-durable)" };

/** The host a prompt id runs on (for a tree leaf; flow steps carry their own). */
export const hostOf = (id: string): Host => (id.startsWith("hub:") ? "hub" : id.startsWith("compaction.") ? "wolfd-pi-durable" : "wolf");

/** Hub rows (hubd GET /v1/settings) as prefixed ids so they cannot collide with a wolf's. */
const hubId = (id: string): string => `hub:${id}`;

/**
 * The consolidation prompt ids a wolf returned: the editable `memory.consolidate-*` pair, or, from an older wolfd that still lists the
 * read-only twins, `pipeline.consolidate` / `pipeline.consolidate-user`. The new ids win when both exist.
 */
function consolidateIds(has: { has(id: string): boolean }): string[] {
  const pick = (now: string, old: string) => (has.has(now) ? now : old);
  return [pick("memory.consolidate-system", "pipeline.consolidate"), pick("memory.consolidate-user", "pipeline.consolidate-user")];
}

/** The step lists of flows A-D (the graph builder chains them). */
function buildFlows(allRows: FlowRow[]): Flow[] {
  const rows = allRows;
  const have = new Set(rows.map((r) => r.id));
  const ids = (...want: string[]): string[] => want.filter((id) => have.has(id));
  let n = 0;
  const step = (s: Omit<FlowStep, "n">): FlowStep => ({ n: ++n, ...s });
  const flow = (key: string, title: string, steps: FlowStep[]): Flow => {
    n = 0;
    return { key, title, steps };
  };

  // Each flow's steps are built after n is reset, so numbering restarts per flow.
  n = 0;
  const work = flow("work", "A. Work creation, stages and graduation", [
    step({ title: "new-work: route and run the pipeline", host: "wolf", ids: ids("new-work") }),
    step({ title: "grilling", host: "wolf", ids: ids("grilling") }),
    step({ title: "to-spec", host: "wolf", ids: ids("to-spec") }),
    step({ title: "to-tickets", host: "wolf", ids: ids("to-tickets") }),
    step({
      title: "Bound to a work item: header and success criteria",
      host: "wolf",
      ids: ids("pipeline.active-work-header", "pipeline.success-criteria-line"),
      note: "Injected into the system prompt of every thread bound to an item, before its stage context.",
    }),
    ...STAGES.map((s) =>
      step({
        title: `Stage: ${s}`,
        host: "wolf",
        ids: ids(`pipeline.stage-context.${s}`),
        note: "Its stage context is injected into the prompt of a thread bound to an item at this stage.",
      }),
    ),
    step({ title: "On completion: task summary", host: "wolf", ids: ids("pipeline.task-summary") }),
    step({ title: "On completion: work record", host: "wolf", ids: ids("pipeline.work-record") }),
    step({
      title: "On graduation: distill (finished item, then standing feature)",
      host: "wolf",
      ids: ids("pipeline.distill-graduation", "pipeline.distill-graduation-standing"),
      note: "Writes a contribution to the KB inbox.",
    }),
  ]);
  n = 0;
  const convo = flow("conversation", "B. Conversation to KB", [
    step({ title: "Observer", host: "wolf", ids: ids("pipeline.observer", "pipeline.observer-user") }),
    step({ title: "Consolidation", host: "wolf", ids: ids(...consolidateIds(have), "pipeline.pack-digest") }),
    step({
      title: "Promote (distill) to the KB inbox",
      host: "wolf",
      ids: ids("pipeline.distill"),
      note: "Ends on the wolf: the contribution lands in the KB inbox, which syncs to the hub.",
    }),
    step({
      title: "Hub curation (KB sweep)",
      host: "hub",
      ids: [],
      crossing: "The flow crosses from the wolf's host to the hub here. Open the KB sweep tab for the hub's prompts.",
    }),
  ]);
  n = 0;
  const crawl = flow("crawl", "C. Crawl", [
    step({ title: "Crawl observer", host: "wolf", ids: ids("pipeline.crawl-observer", "pipeline.crawl-observer-user") }),
    step({ title: "Crawl consolidation", host: "wolf", ids: ids("pipeline.crawl-consolidate", "pipeline.crawl-consolidate-user") }),
    step({ title: "Crawl journey", host: "wolf", ids: ids("pipeline.crawl-journey", "pipeline.crawl-journey-user") }),
    step({
      title: "Release",
      host: "wolf",
      ids: [],
      note: "Publishes the crawl's topics to the KB inbox. No prompt runs here. It then joins flow B at step 4 (hub curation).",
    }),
  ]);
  n = 0;
  const compaction = flow("compaction", "D. Thread lifecycle: compaction", [
    step({
      title: "Automatic compaction (context nearly full)",
      host: "wolfd-pi-durable",
      ids: ids("compaction.pi-durable-system", "compaction.pi-durable-instructions"),
    }),
    step({ title: "Manual compaction (the owner asks)", host: "wolfd-pi-durable", ids: [], note: "Runs the same two prompts as the automatic step." }),
  ]);
  return [work, convo, crawl, compaction];
}

// ---- One dependency graph per flow (the Prompts page draws these; there is no list view). ----

export type GraphKey = "system" | "request" | "subagents" | "tools" | "work" | "kb" | "memory" | "crawl" | "sweep" | "compaction";
type PromptsTab = GraphKey;
/** The tabs, in order. */
export const PROMPT_TABS: ReadonlyArray<{ key: PromptsTab; title: string }> = [
  { key: "system", title: "System prompt" },
  { key: "request", title: "Per request" },
  { key: "subagents", title: "Subagents" },
  { key: "tools", title: "Tools" },
  { key: "work", title: "Work creation" },
  { key: "kb", title: "Conversation to KB" },
  { key: "memory", title: "Memory" },
  { key: "crawl", title: "Crawl" },
  { key: "sweep", title: "KB sweep" },
  { key: "compaction", title: "Compaction" },
];

type NodeMarker = "editable" | "partly editable" | "read-only" | "no prompt";
export interface GraphNodeDef {
  /** Unique within its graph; the prompt id for a one-prompt node, so `?node=pipeline.observer` works. */
  id: string;
  title: string;
  host: Host;
  marker: NodeMarker;
  /** The prompt ids the node's side panel opens (hub rows are `hub:<id>`); empty for a step that runs no prompt. */
  ids: string[];
  /** A small second line on the node; only where it says something the title and markers do not. */
  sub?: string;
  note?: string;
  hubMissing?: boolean;
  /** Clicking the node opens this graph's tab instead of a reader. */
  link?: GraphKey;
}
/** `from` feeds `to`: it is read, or runs, before it (left to right in the drawing). */
export interface GraphEdgeDef {
  from: string;
  to: string;
}
export interface PromptGraph {
  key: GraphKey;
  title: string;
  nodes: GraphNodeDef[];
  edges: GraphEdgeDef[];
}

/** `hubRows` null: the hub is not connected. */
export function buildGraphs(allRows: FlowRow[], hubRows: FlowRow[] | null): PromptGraph[] {
  const rows = allRows;
  const byId = new Map<string, FlowRow>(rows.map((r) => [r.id, r]));
  for (const h of hubRows ?? []) byId.set(hubId(h.id), { ...h, editable: false });
  const markerOf = (ids: string[]): NodeMarker => {
    const es = ids.map((i) => byId.get(i)?.editable).filter((e): e is boolean => e !== undefined);
    return !es.length ? "no prompt" : es.every(Boolean) ? "editable" : es.some(Boolean) ? "partly editable" : "read-only";
  };
  const leaf = (id: string, extra: Partial<GraphNodeDef> = {}): GraphNodeDef => ({
    id,
    title: byId.get(id)?.label ?? id,
    host: hostOf(id),
    marker: markerOf([id]),
    ids: [id],
    ...extra,
  });
  const chain = (ids: string[]): GraphEdgeDef[] => ids.slice(1).map((to, i) => ({ from: ids[i]!, to }));

  // System prompt: the blocks in composition order, the editable sources feeding their blocks, and the collapsed Tools node.
  const tree = buildTree(allRows);
  const sysNodes: GraphNodeDef[] = [];
  const sysEdges: GraphEdgeDef[] = [];
  const blocks: string[] = [];
  for (const it of tree.find((n) => n.key === "system")?.items ?? []) {
    sysNodes.push(leaf(it.id));
    blocks.push(it.id);
    if (it.editedIn) {
      sysNodes.push(leaf(it.editedIn));
      sysEdges.push({ from: it.editedIn, to: it.id });
    }
  }
  sysEdges.push(...chain(blocks));
  const toolIds = tree.find((n) => n.key === "tools")?.items.map((i) => i.id) ?? [];
  if (toolIds.length) sysNodes.push({ id: "tools", title: `Tools (${toolIds.length})`, host: "wolf", marker: markerOf(toolIds), ids: [], link: "tools" });
  const system: PromptGraph = { key: "system", title: "System prompt", nodes: sysNodes, edges: sysEdges };

  // Subagents: the main wolf to each profile to the standards its frontmatter names; a standard no profile names stands apart.
  const subTree = tree.find((n) => n.key === "subagents");
  const subNodes: GraphNodeDef[] = [
    {
      id: "main-wolf",
      title: "Main wolf",
      host: "wolf",
      marker: "no prompt",
      ids: [],
      note: "Spawns the helper profiles; each reads the standards its frontmatter names.",
    },
  ];
  const subEdges: GraphEdgeDef[] = [];
  const read = new Set<string>();
  for (const sa of subTree?.subagents ?? []) {
    subNodes.push(leaf(sa.id));
    subEdges.push({ from: "main-wolf", to: sa.id }, ...sa.reads.map((to) => ({ from: sa.id, to })));
    for (const r of sa.reads) read.add(r);
  }
  subNodes.push(...[...read].map((id) => leaf(id)));
  subNodes.push(...(subTree?.items ?? []).map((i) => leaf(i.id, { sub: "not read by any profile" })));
  const subagents: PromptGraph = { key: "subagents", title: "Subagents", nodes: subNodes, edges: subEdges };

  // Tools: the wolf to one node per extension (as the catalog groups them) to each tool.
  const toolNodes: GraphNodeDef[] = [{ id: "main-wolf", title: "Main wolf", host: "wolf", marker: "no prompt", ids: [] }];
  const toolEdges: GraphEdgeDef[] = [];
  const groups = new Map<string, string[]>();
  for (const id of toolIds) {
    const ext = /^extension (.+)$/.exec(byId.get(id)?.file ?? "")?.[1] ?? "wolfd";
    (groups.get(ext) ?? groups.set(ext, []).get(ext)!).push(id);
  }
  for (const [ext, ids] of groups) {
    const gid = `tools:${ext}`;
    toolNodes.push({ id: gid, title: ext === "wolfd" ? "wolfd (built in)" : ext, host: "wolf", marker: markerOf(ids), ids });
    toolEdges.push({ from: "main-wolf", to: gid }, ...ids.map((to) => ({ from: gid, to })));
    toolNodes.push(...ids.map((id) => leaf(id)));
  }
  const tools: PromptGraph = { key: "tools", title: "Tools", nodes: toolNodes, edges: toolEdges };

  // The flows A-D become chains of their steps.
  const flows = buildFlows(allRows);
  const flowOf = (k: string) => flows.find((f) => f.key === k)!;
  const stepNode = (fk: string, st: FlowStep): GraphNodeDef => {
    const hub = st.host === "hub";
    const id = hub ? "hub-curation" : (st.ids[0] ?? `step:${fk}:${st.n}`);
    return {
      id,
      title: st.title,
      host: st.host,
      marker: markerOf(st.ids),
      ids: st.ids,
      ...(hub ? { note: st.crossing, link: "sweep" as const, ...(hubRows === null ? { hubMissing: true } : {}) } : st.note ? { note: st.note } : {}),
    };
  };
  const chained = (key: GraphKey, title: string, fk: string): PromptGraph => {
    const nodes = flowOf(fk).steps.map((st) => stepNode(fk, st));
    return { key, title, nodes, edges: chain(nodes.map((n) => n.id)) };
  };
  const work = chained("work", "Work creation", "work");
  const kb = chained("kb", "Conversation to KB", "conversation");
  const crawl = chained("crawl", "Crawl", "crawl");
  const hubNode = kb.nodes.find((n) => n.id === "hub-curation");
  if (hubNode) {
    crawl.nodes.push({ ...hubNode, sub: "joins Conversation to KB" });
    crawl.edges.push({ from: crawl.nodes[crawl.nodes.length - 2]!.id, to: "hub-curation" });
  }

  const compNodes: GraphNodeDef[] = [
    { id: "step:compaction:auto", title: "Automatic compaction", host: "wolfd-pi-durable", marker: "no prompt", ids: [] },
    {
      id: "step:compaction:manual",
      title: "Manual compaction",
      host: "wolfd-pi-durable",
      marker: "no prompt",
      ids: [],
      note: "Runs the same two prompts as the automatic step.",
    },
    ...["compaction.pi-durable-system", "compaction.pi-durable-instructions"].filter((id) => byId.has(id)).map((id) => leaf(id)),
  ];
  const compPrompts = compNodes.slice(2).map((n) => n.id);
  const compaction: PromptGraph = {
    key: "compaction",
    title: "Compaction",
    nodes: compNodes,
    edges: [
      ...(compPrompts[0]
        ? [
            { from: "step:compaction:auto", to: compPrompts[0] },
            { from: "step:compaction:manual", to: compPrompts[0] },
          ]
        : []),
      ...chain(compPrompts),
    ],
  };

  // KB sweep (hub): the order kb/src/librarian/sweep/sweep.ts runs the oracles (subject match, near-miss confirm, section pick when the
  // entry is placed, produce), then the reorg maintenance (reorg.ts: split an oversized section, then summarise and label it).
  const SWEEP: Array<{ id: string; label: string; note?: string }> = [
    { id: "sweep.match-subject", label: "Match the subject" },
    { id: "sweep.confirm-subject", label: "Confirm the subject", note: "Only for a near miss: the nearest entry scored high but the first check said new." },
    {
      id: "sweep.section-pick",
      label: "Pick the section",
      note: "The fallback when tree placement cannot place the entry; a merge keeps its entry's section.",
    },
    { id: "sweep.produce", label: "Write the entry (produce)" },
    { id: "sweep.split-section", label: "Split an oversized section", note: "Maintenance pass (post-sweep reorg, off by default, and rebuild)." },
    { id: "sweep.section-summary", label: "Section summary", note: "Maintenance pass: runs for a section whose members changed." },
    { id: "sweep.label-section", label: "Section label", note: "Maintenance pass: titles the section from its summary." },
  ];
  const hubLabel = (id: string) => byId.get(hubId(id))?.label ?? SWEEP.find((x) => x.id === id)?.label ?? id;
  const hubLeaf = (id: string, note?: string): GraphNodeDef => ({
    id: hubId(id),
    title: hubLabel(id),
    host: "hub",
    marker: "read-only",
    ids: [hubId(id)],
    ...(note ? { note } : {}),
  });
  const sweepIds = new Set(SWEEP.map((x) => x.id));
  const sweepNodes: GraphNodeDef[] = [
    {
      id: "inbox",
      title: "Inbox (contributions from every wolf)",
      host: "hub",
      marker: "no prompt",
      ids: [],
      note: "Every wolf's promoted contributions arrive here; the sweep drains them one at a time.",
    },
    ...SWEEP.map((x) => hubLeaf(x.id, x.note)),
  ];
  const sw = (id: string) => hubId(id);
  const sweepEdges: GraphEdgeDef[] = [
    { from: "inbox", to: sw("sweep.match-subject") },
    { from: sw("sweep.match-subject"), to: sw("sweep.confirm-subject") },
    { from: sw("sweep.match-subject"), to: sw("sweep.section-pick") },
    { from: sw("sweep.confirm-subject"), to: sw("sweep.section-pick") },
    { from: sw("sweep.section-pick"), to: sw("sweep.produce") },
    { from: sw("sweep.produce"), to: sw("sweep.split-section") },
    { from: sw("sweep.split-section"), to: sw("sweep.section-summary") },
    { from: sw("sweep.section-summary"), to: sw("sweep.label-section") },
  ];
  const unknownHub = (hubRows ?? []).map((h) => h.id).filter((id) => !sweepIds.has(id));
  if (unknownHub.length) {
    sweepNodes.push(
      { id: "other", title: "Other (not placed in the sweep)", host: "hub", marker: "no prompt", ids: [] },
      ...unknownHub.map((id) => hubLeaf(id)),
    );
    sweepEdges.push(...unknownHub.map((id) => ({ from: "other", to: hubId(id) })));
  }
  const sweep: PromptGraph = { key: "sweep", title: "KB sweep", nodes: sweepNodes, edges: sweepEdges };

  // Per request: the extension sections wolfd re-renders every request (in the order the model sees them), then the text wolfd and the
  // harness inject (task notices, ask answers, sub-agent deliveries, child instructions, nudges, guard refusals). All read-only.
  const reqNodes: GraphNodeDef[] = [];
  const reqEdges: GraphEdgeDef[] = [];
  const sections = ["wolf_memory", "wolf_memory_retired", "kb_access", "task_tools", "active_task"].map((s) => `request.${s}`).filter((id) => byId.has(id));
  reqNodes.push(...sections.map((id) => leaf(id)));
  reqEdges.push(...chain(sections));
  const DELIVERY_GROUPS: Array<{ id: string; title: string; note: string; ids: string[] }> = [
    {
      id: "group:notices",
      title: "Notices and answers",
      note: "User-role messages wolfd writes into the main wolf's turn.",
      ids: [
        "delivery.task-notice",
        "delivery.ask-answer-submitted",
        "delivery.ask-answer-answered",
        "delivery.ask-answer-skipped",
        "delivery.ask-revise-not-applied",
      ],
    },
    {
      id: "group:subagents",
      title: "Sub-agent deliveries and instructions",
      note: "What a parent receives from a child, and what the child is told at spawn.",
      ids: [
        "delivery.subagent-completed",
        "delivery.subagent-failed",
        "delivery.subagent-asks",
        "delivery.subagent-stopped",
        "delivery.subagent-child-instructions",
      ],
    },
    {
      id: "group:nudges",
      title: "Continue and retry nudges",
      note: "Sent after tool rounds and on retries, and the errors the owner sees.",
      ids: ["delivery.continue-prompt", "delivery.empty-ack-nudge", "delivery.dropped-call-message", "delivery.empty-ack-message"],
    },
    {
      id: "group:guards",
      title: "Guard refusals",
      note: "What a subagent's bash tool answers when the command guard blocks a command.",
      ids: ["delivery.guard-read-only", "delivery.guard-worker"],
    },
  ];
  for (const g of DELIVERY_GROUPS) {
    const have = g.ids.filter((id) => byId.has(id));
    if (!have.length) continue;
    reqNodes.push({ id: g.id, title: g.title, host: "wolf", marker: markerOf(have), ids: [], note: g.note }, ...have.map((id) => leaf(id)));
    reqEdges.push(...have.map((to) => ({ from: g.id, to })));
  }
  const request: PromptGraph = { key: "request", title: "Per request", nodes: reqNodes, edges: reqEdges };

  // Memory: the whole memory prompt chain on one graph. Live memory (observe, consolidate, promote), then the KB hand-off to the hub's
  // sweep; work memory (log, compact, distill, record, tidy, summary) fed by work-tagged observations; graduation; and the work context
  // injected into a thread bound to an item. Crawl keeps its own tab.
  const memNodes: GraphNodeDef[] = [];
  const memEdges: GraphEdgeDef[] = [];
  const memChain = (want: string[]): string[] => {
    const ids = want.filter((id) => byId.has(id));
    for (const id of ids) if (!memNodes.some((n) => n.id === id)) memNodes.push(leaf(id));
    memEdges.push(...chain(ids));
    return ids;
  };
  memChain(["pipeline.observer", "pipeline.observer-user", ...consolidateIds(byId), "pipeline.pack-digest", "pipeline.distill"]);
  if (byId.has("pipeline.distill")) {
    memNodes.push({
      id: "hub-curation",
      title: "Hub curation (KB sweep)",
      host: "hub",
      marker: markerOf(SWEEP.map((x) => hubId(x.id))),
      ids: [],
      link: "sweep",
      note: "The contribution lands in the KB inbox; the hub's sweep prompts are on the KB sweep tab.",
      ...(hubRows === null ? { hubMissing: true } : {}),
    });
    memEdges.push({ from: "pipeline.distill", to: "hub-curation" });
  }
  memChain(["pipeline.clarity-block"]);
  const workChain = memChain([
    "pipeline.work-log",
    "pipeline.work-compact",
    "pipeline.work-distill",
    "pipeline.work-record",
    "pipeline.work-tidy",
    "pipeline.task-summary",
  ]);
  if (workChain[0] && byId.has("pipeline.observer")) memEdges.push({ from: "pipeline.observer", to: workChain[0] });
  const grad = memChain(["pipeline.work-tidy", "pipeline.distill-graduation", "pipeline.distill-graduation-standing"]);
  if (grad.length > 1 && byId.has("pipeline.distill")) memEdges.push({ from: "pipeline.distill", to: grad[1]! });
  memChain(["pipeline.active-work-header", "pipeline.success-criteria-line", ...STAGES.map((s) => `pipeline.stage-context.${s}`)]);
  // With the hub connected the sweep and reorg prompts follow the hand-off on this same graph, so the chain is whole (the KB sweep tab keeps its own view).
  if (hubRows !== null && byId.has(hubId("sweep.match-subject"))) {
    memNodes.push(...sweepNodes.filter((n) => n.id !== "inbox"));
    memEdges.push(...sweepEdges.filter((e) => e.from !== "inbox"), { from: "hub-curation", to: hubId("sweep.match-subject") });
  }
  const memory: PromptGraph = { key: "memory", title: "Memory", nodes: memNodes, edges: memEdges };

  // Anything no graph places gets its own node under Other on the System prompt graph, so a new prompt never vanishes.
  const graphs = [system, request, subagents, tools, work, kb, memory, crawl, sweep, compaction];
  const placed = new Set(graphs.flatMap((g) => g.nodes.flatMap((n) => n.ids)));
  const otherIds = rows.filter((r) => !placed.has(r.id)).map((r) => r.id);
  if (otherIds.length) {
    system.nodes.push({ id: "other", title: "Other (not placed in a flow)", host: "wolf", marker: "no prompt", ids: [] }, ...otherIds.map((id) => leaf(id)));
    system.edges.push(...otherIds.map((id) => ({ from: "other", to: id })));
  }
  return graphs;
}

/** The layout component reads an edge as "from depends on to": prerequisites sit left. A feed a→b is that edge reversed. */
export const dependencyEdges = (edges: GraphEdgeDef[]): GraphEdgeDef[] => edges.map((e) => ({ from: e.to, to: e.from }));

export interface PromptsUrlState {
  graph: PromptsTab;
  node?: string;
}
/** `?graph=kb&node=pipeline.observer`; an unknown graph (and an old `main`) is the System prompt tab, which adds nothing to the URL. */
export function parsePromptsUrl(search: string): PromptsUrlState {
  const p = new URLSearchParams(search);
  const g = p.get("graph");
  const graph = PROMPT_TABS.find((t) => t.key === (g === "main" ? "system" : g))?.key ?? "system";
  const node = p.get("node");
  return { graph, ...(node ? { node } : {}) };
}
export function promptsUrlSearch(s: PromptsUrlState): string {
  const p = new URLSearchParams();
  if (s.graph !== "system") p.set("graph", s.graph);
  if (s.node) p.set("node", s.node);
  const q = p.toString();
  return q ? `?${q}` : "";
}
