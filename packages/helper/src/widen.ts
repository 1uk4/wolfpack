import type { State } from "./state.js";
import type { Statement } from "./statement.js";

type Change = Statement["change"];
type Rule = Extract<Change, { kind: "rules" }>["rules"][number];
type Service = State["users"][number]["services"][number];
type Block = State["blocks"][number];

const RANK: Record<Rule["mode"], number> = { off: 0, ask: 1, allow: 2 };

const byTool = (rules: Rule[]) => new Map(rules.map((rule) => [rule.tool, rule]));
const definitionOf = (rule: Rule | undefined) => (rule && rule.mode !== "off" ? rule.definition : undefined);

function rulesWiden(old: Rule[], wanted: Rule[]): boolean {
  const before = byTool(old);
  return [...byTool(wanted).values()].some((rule) => {
    const had = before.get(rule.tool);
    const rank = RANK[rule.mode] as number | undefined;
    const hadRank = had ? (RANK[had.mode] as number | undefined) : RANK.off;
    if (rank === undefined || hadRank === undefined) return true;
    return rank > hadRank || (rule.mode !== "off" && definitionOf(rule) !== definitionOf(had));
  });
}

export const covers = (block: Block, old: Block) => block.service === old.service && (block.tool === undefined || block.tool === old.tool);

const unrecognised = (_change: never): boolean => true;

export function widens(services: Service[], blocks: Block[], change: Change): boolean {
  switch (change.kind) {
    case "key":
      return true;
    case "rules":
      return rulesWiden(services.find((s) => s.service === change.service)?.rules ?? [], change.rules);
    case "blocks":
      return !blocks.every((old) => change.blocks.some((block) => covers(block, old)));
    case "disconnect":
    case "approval":
      return false;
    default:
      return unrecognised(change);
  }
}
