/**
 * `workspace.yaml`: the per-workspace file at the workspace root (design 01, decision 0029).
 * Parsing and validation only. The hub copy of a pushed file keeps the shape; paths (`standards`,
 * `graduation.prompt`, `adapter.config`) stay on the client. Roles are never in the file: they are
 * derived from pack.yaml, so a non-empty `roles:` is refused.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import {
  ADAPTER_CAPABILITIES,
  ADAPTER_KINDS,
  CAPABILITIES,
  DEFAULT_MAX_DELIVERABLE_DEPTH,
  DEFAULT_WORKSPACE_SHAPE,
  GATES,
  GATE_VALUES,
  PHASES,
  ROLES,
  SHAPE_VERSION,
  validateShape,
  type AdapterKind,
  type GateName,
  type GateValue,
  type KindDef,
  type PushedShape,
  type RecordSettings,
  type StageDef,
} from "@wolfpack/work";

export const WORKSPACE_FILE = "workspace.yaml";

/** How a task branch lands on its feature branch: today's rebase + fast-forward, or a merge commit. */
export const MERGE_STYLES = ["rebase-ff", "merge-commit"] as const;
export type MergeStyle = (typeof MERGE_STYLES)[number];

/** `adapter.config`: client-side only, never sent to the hub. */
export interface AdapterConfig {
  homeBranch?: string;
  releaseBranch?: string;
  merge?: MergeStyle;
  /** Worktrees root. Relative paths resolve against the wolf home, `~/` against the user's home. */
  worktrees?: string;
  autosquash?: boolean;
  /** Where the workspace's instructions live: on the hub or in repo files. A folder adapter implies hub. */
  instructions?: "hub" | "repo";
}

/**
 * `tests:` in workspace.yaml: how agents run tests in this workspace. Optional; without it nothing is enforced.
 *
 *   tests:
 *     run: node packages/cli/dist/bin/wolfpack.js run test -- run <files>   # the one approved command, shown to the agent
 *     direct: ["pnpm * test", "vitest", "node --test"]                      # commands that bypass it and are refused
 *
 * Pattern syntax (no regex): space-separated words matched against the leading words of each simple command
 * (split at `;` `&&` `||` `|` `&` and newlines; leading VAR=x assignments skipped; the first word may carry a
 * path, so `./node_modules/.bin/vitest` matches `vitest`). A word matches exactly; `*` matches any number of words
 * (including none). A pattern matches when it is a prefix of the command's words, so `pnpm * test` matches
 * `pnpm test`, `pnpm -r test` and `pnpm --filter x test` but not `pnpm test:live`. Only command position is
 * looked at, so `grep vitest x` never matches.
 */
export interface TestRules {
  run: string;
  direct: string[];
}

export interface WorkspaceFile {
  name: string;
  /** The hub workspace/domain id; defaults to `name`. */
  domain: string;
  title?: string;
  area: string[];
  adapter: { kind: AdapterKind; config: AdapterConfig };
  /** Standard name to file path, plus `needs`. Kept in the loader's override order by the agents package. */
  standards: Record<string, string>;
  /** `standards.needs`: capabilities each named standard requires (default: git needs status and history). */
  standardNeeds: Record<string, string[]>;
  /** The `tests:` block when valid. A bad block is dropped with an entry in `testRuleWarnings`. */
  testRules?: TestRules;
  testRuleWarnings: string[];
  /** The hub-bound part: kinds, stages, placement, gates, adapter kind and capabilities. */
  shape: PushedShape;
}

export class WorkspaceFileError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`invalid ${WORKSPACE_FILE}: ${issues.join("; ")}`);
    this.name = "WorkspaceFileError";
  }
}

const TOP_KEYS = new Set([
  "version",
  "name",
  "domain",
  "title",
  "area",
  "adapter",
  "standards",
  "kinds",
  "stages",
  "placement",
  "requires",
  "roles",
  "gates",
  "record",
  "graduation",
  "systems",
  "tests",
]);
const CONFIG_KEYS = new Set(["homeBranch", "releaseBranch", "merge", "worktrees", "autosquash", "instructions"]);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** Parse the text of a workspace.yaml. Throws `WorkspaceFileError` listing every problem. */
export function parseWorkspaceFile(text: string): WorkspaceFile {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (e) {
    throw new WorkspaceFileError([`not valid YAML: ${(e as Error).message.split("\n")[0]}`]);
  }
  const issues: string[] = [];
  if (!isObj(doc)) throw new WorkspaceFileError(["the file must be a YAML mapping"]);
  for (const k of Object.keys(doc)) if (!TOP_KEYS.has(k)) issues.push(`unknown key "${k}"`);
  if ((doc.version ?? SHAPE_VERSION) !== SHAPE_VERSION) issues.push(`version must be ${SHAPE_VERSION}`);
  if (!isStr(doc.name)) issues.push("name is required");
  if (doc.roles !== undefined && !(isObj(doc.roles) && Object.keys(doc.roles).length === 0)) {
    issues.push("roles are derived from pack.yaml and never edited here: remove the roles block");
  }

  const adapter = isObj(doc.adapter) ? doc.adapter : {};
  const kind = (adapter.kind ?? "folder") as AdapterKind;
  if (!(ADAPTER_KINDS as readonly string[]).includes(kind)) issues.push(`adapter.kind must be one of ${ADAPTER_KINDS.join(", ")}`);
  const config: AdapterConfig = {};
  if (adapter.config !== undefined) {
    if (!isObj(adapter.config)) issues.push("adapter.config must be a mapping");
    else {
      const c = adapter.config;
      for (const k of Object.keys(c)) if (!CONFIG_KEYS.has(k)) issues.push(`unknown adapter.config key "${k}"`);
      if (c.homeBranch !== undefined) {
        if (isStr(c.homeBranch)) config.homeBranch = c.homeBranch;
        else issues.push("adapter.config.homeBranch must be a string");
      }
      if (c.releaseBranch !== undefined) {
        if (isStr(c.releaseBranch)) config.releaseBranch = c.releaseBranch;
        else issues.push("adapter.config.releaseBranch must be a string");
      }
      if (c.worktrees !== undefined) {
        if (isStr(c.worktrees)) config.worktrees = c.worktrees;
        else issues.push("adapter.config.worktrees must be a path string");
      }
      if (c.autosquash !== undefined) {
        if (typeof c.autosquash === "boolean") config.autosquash = c.autosquash;
        else issues.push("adapter.config.autosquash must be true or false");
      }
      if (c.instructions !== undefined) {
        if (c.instructions === "hub" || c.instructions === "repo") config.instructions = c.instructions;
        else issues.push("adapter.config.instructions must be hub or repo");
      }
      if (c.merge !== undefined) {
        if ((MERGE_STYLES as readonly unknown[]).includes(c.merge)) config.merge = c.merge as MergeStyle;
        else issues.push(`adapter.config.merge must be one of ${MERGE_STYLES.join(", ")}`);
      }
    }
  }

  const standards: Record<string, string> = {};
  const standardNeeds: Record<string, string[]> = {};
  if (doc.standards !== undefined) {
    if (!isObj(doc.standards)) issues.push("standards must be a mapping of name to file path");
    else
      for (const [k, v] of Object.entries(doc.standards)) {
        if (k === "needs") {
          if (!isObj(v)) {
            issues.push("standards.needs must map a standard to a list of capabilities");
            continue;
          }
          for (const [std, caps] of Object.entries(v)) {
            if (Array.isArray(caps) && caps.every((c) => (CAPABILITIES as readonly unknown[]).includes(c))) standardNeeds[std] = caps.map(String);
            else issues.push(`standards.needs.${std} must list capabilities (${CAPABILITIES.join(", ")})`);
          }
          continue;
        }
        if (isStr(v)) standards[k] = v;
        else issues.push(`standards.${k} must be a file path`);
      }
  }

  const kinds: KindDef[] = [];
  const kindsIn = doc.kinds ?? DEFAULT_WORKSPACE_SHAPE.kinds;
  if (!Array.isArray(kindsIn)) issues.push("kinds must be a list of { name, role, parents?, needsCriteria?, stages? }");
  else
    for (const [i, k] of kindsIn.entries()) {
      if (!isObj(k) || !isStr(k.name) || !isStr(k.role)) {
        issues.push(`kinds[${i}] needs a name and a role (${ROLES.join(", ")})`);
        continue;
      }
      kinds.push({
        name: k.name,
        role: k.role as KindDef["role"],
        parents: Array.isArray(k.parents) ? k.parents.map(String) : [],
        needsCriteria: k.needsCriteria === true,
        ...(Array.isArray(k.stages) ? { stages: k.stages.map(String) } : {}),
      });
    }
  const stages: StageDef[] = [];
  const stagesIn = doc.stages ?? DEFAULT_WORKSPACE_SHAPE.stages;
  if (!Array.isArray(stagesIn)) issues.push(`stages must be a list of { name, phase } in pipeline order (phases: ${PHASES.join(", ")})`);
  else
    for (const [i, s] of stagesIn.entries()) {
      if (!isObj(s) || !isStr(s.name) || !isStr(s.phase)) {
        issues.push(`stages[${i}] needs a name and a phase`);
        continue;
      }
      stages.push({ name: s.name, phase: s.phase as StageDef["phase"] });
    }

  const placement = isObj(doc.placement) ? doc.placement : {};
  const gatesIn = isObj(doc.gates) ? doc.gates : {};
  const gates = { graduate: "owner", archive: "owner", reassign: "owner" } as Record<GateName, GateValue>;
  for (const g of GATES)
    if (gatesIn[g] !== undefined) {
      if ((GATE_VALUES as readonly unknown[]).includes(gatesIn[g])) gates[g] = gatesIn[g] as GateValue;
      else issues.push(`gates.${g} must be owner or none`);
    }

  // Record caps (02 section 3): numbers only here; validateShape checks the range and the kind names.
  const limitsOf = (v: unknown, where: string): Record<string, number> => {
    const out: Record<string, number> = {};
    if (v === undefined) return out;
    if (!isObj(v)) {
      issues.push(`${where} must be a map of lineMax, linesPerCall, totalMax`);
      return out;
    }
    for (const [k, n] of Object.entries(v)) {
      if (where === "record" && k === "kinds") continue;
      if (!(["lineMax", "linesPerCall", "totalMax"] as string[]).includes(k))
        issues.push(`${where}.${k} is not a record limit (lineMax, linesPerCall, totalMax)`);
      else if (typeof n !== "number") issues.push(`${where}.${k} must be a number`);
      else out[k] = n;
    }
    return out;
  };
  let record: RecordSettings | undefined;
  if (doc.record !== undefined) {
    const kindsIn = isObj(doc.record) && isObj(doc.record.kinds) ? doc.record.kinds : {};
    const kindsOut: Record<string, Record<string, number>> = {};
    for (const [k, v] of Object.entries(kindsIn)) kindsOut[k] = limitsOf(v, `record.kinds.${k}`);
    record = { ...limitsOf(doc.record, "record"), ...(Object.keys(kindsOut).length ? { kinds: kindsOut } : {}) };
  }

  // `tests:` is advisory: a bad block warns and is dropped, it never rejects the file.
  const testRuleWarnings: string[] = [];
  let testRules: TestRules | undefined;
  if (doc.tests !== undefined) {
    const t = isObj(doc.tests) ? doc.tests : {};
    if (!isObj(doc.tests)) testRuleWarnings.push("tests must be a mapping with run and direct");
    else {
      if (!isStr(t.run)) testRuleWarnings.push("tests.run must be a non-empty command");
      if (!Array.isArray(t.direct) || !t.direct.every(isStr)) testRuleWarnings.push("tests.direct must be a list of command patterns");
    }
    if (testRuleWarnings.length === 0) testRules = { run: (t.run as string).trim(), direct: (t.direct as string[]).map((d) => d.trim()) };
  }

  const shape: PushedShape = {
    version: SHAPE_VERSION,
    kinds,
    stages,
    placement: { maxDeliverableDepth: typeof placement.maxDeliverableDepth === "number" ? placement.maxDeliverableDepth : DEFAULT_MAX_DELIVERABLE_DEPTH },
    gates,
    ...(record ? { record } : {}),
    adapter: { kind, capabilities: ADAPTER_CAPABILITIES[kind] ?? ADAPTER_CAPABILITIES.folder },
  };
  if (issues.length === 0) {
    for (const i of validateShape({ ...shape, revision: 0, roles: {} })) issues.push(i.message);
  }
  if (issues.length > 0) throw new WorkspaceFileError(issues);
  if (kind === "folder") config.instructions = "hub";
  return {
    name: doc.name as string,
    domain: isStr(doc.domain) ? doc.domain : (doc.name as string),
    ...(isStr(doc.title) ? { title: doc.title } : {}),
    area: Array.isArray(doc.area) ? doc.area.map(String) : [],
    adapter: { kind, config },
    standards,
    standardNeeds,
    ...(testRules ? { testRules } : {}),
    testRuleWarnings,
    shape,
  };
}

/** The workspace.yaml at or above `from` (stopping at the git toplevel, or after 8 levels), or null. */
export function findWorkspaceFile(from: string): string | null {
  let dir = resolve(from);
  for (let i = 0; i < 8; i++) {
    const f = join(dir, WORKSPACE_FILE);
    if (existsSync(f)) return f;
    if (existsSync(join(dir, ".git"))) return null;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

/** Whether `from` sits inside a git checkout (a `.git` dir or file at or above it). */
export function insideGitCheckout(from: string): boolean {
  let dir = resolve(from);
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, ".git"))) return true;
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
  return false;
}

export function readWorkspaceFile(path: string): WorkspaceFile {
  return parseWorkspaceFile(readFileSync(path, "utf8"));
}
