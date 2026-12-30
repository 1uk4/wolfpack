import type { ConnectionTool, ToolRule, ToolStatus } from "@wolfpack/protocol";

export interface ServiceRow {
  id: string;
  label: string;
  reads: string;
  warning?: string;
  tools: readonly string[];
}

export type ServiceRowState = "off" | "allowed" | "ask" | "partly" | "changed" | "blocked" | "unavailable";

export interface ServiceRowView extends Pick<ServiceRow, "id" | "label" | "reads" | "warning"> {
  state: ServiceRowState;
  members: { name: string; status: ToolStatus }[];
  allow: ToolRule[];
  ask: ToolRule[];
  needsReview: ToolRule[];
  off: ToolRule[];
}

function rowState(members: ServiceRowView["members"]): ServiceRowState {
  const listed = members.filter((m) => m.status !== "unavailable");
  if (listed.length === 0) return "unavailable";
  if (listed.some((m) => m.status === "changed")) return "changed";
  const open = listed.filter((m) => m.status !== "blocked");
  if (open.length === 0) return "blocked";
  const allowed = open.filter((m) => m.status === "allowed").length;
  const ask = open.filter((m) => m.status === "ask").length;
  if (allowed === open.length) return "allowed";
  if (ask === open.length) return "ask";
  return allowed + ask === 0 ? "off" : "partly";
}

export function expandServiceRows(rows: readonly ServiceRow[], tools: readonly ConnectionTool[]): ServiceRowView[] {
  const byName = new Map(tools.map((t) => [t.name, t]));
  return rows.map(({ tools: names, ...row }) => {
    const members = names.map((name) => ({ name, status: byName.get(name)?.status ?? "unavailable" }));
    const allow: ToolRule[] = [];
    const ask: ToolRule[] = [];
    const needsReview: ToolRule[] = [];
    const off: ToolRule[] = [];
    for (const name of names) {
      const tool = byName.get(name);
      if (!tool) continue;
      off.push({ tool: name, mode: "off" });
      if (tool.status === "blocked" || tool.status === "unavailable" || !tool.hash) continue;
      if (tool.status === "changed") needsReview.push({ tool: name, mode: "allow", hash: tool.hash });
      else {
        allow.push({ tool: name, mode: "allow", hash: tool.hash });
        ask.push({ tool: name, mode: "ask", hash: tool.hash });
      }
    }
    return { ...row, state: rowState(members), members, allow, ask, needsReview, off };
  });
}
