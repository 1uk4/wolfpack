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
  reviewAsk: ToolRule[];
  wasAsk: string[];
  switchedOff: string[];
}

export type ShownTool = ConnectionTool & { blockWaits?: true };

const MODE_STATUS = { off: "off", allow: "allowed", ask: "ask" } as const;

export const shownStatus = (t: ShownTool): ToolStatus => (t.blockWaits ? MODE_STATUS[t.mode] : t.status);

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
    const members = names.map((name) => {
      const tool = byName.get(name);
      return { name, status: tool ? shownStatus(tool) : ("unavailable" as const) };
    });
    const allow: ToolRule[] = [];
    const askable: ToolRule[] = [];
    const needsReview: ToolRule[] = [];
    const off: ToolRule[] = [];
    const shut: ToolRule[] = [];
    const unreviewed: ToolRule[] = [];
    const wasAsk: string[] = [];
    for (const name of names) {
      const tool = byName.get(name);
      const stop: ToolRule = { tool: name, mode: "off" };
      if (tool) off.push(stop);
      const usable = tool && tool.status !== "blocked" && tool.status !== "unavailable" && tool.hash ? tool.hash : null;
      if (usable === null) {
        if (tool?.mode !== "ask") shut.push(stop);
      } else if (tool?.status === "changed") {
        needsReview.push({ tool: name, mode: "allow", hash: usable });
        if (tool.mode === "ask") wasAsk.push(name);
        else unreviewed.push(stop);
      } else {
        allow.push({ tool: name, mode: "allow", hash: usable });
        askable.push({ tool: name, mode: "ask", hash: usable });
      }
    }
    const ask = askable.length ? [...askable, ...shut, ...unreviewed] : [];
    const reviewed = needsReview.map((r): ToolRule => (r.mode === "off" ? r : { ...r, mode: "ask" }));
    const reviewAsk = reviewed.length ? [...reviewed, ...shut] : [];
    const switchedOff = ask.length ? unreviewed.map((r) => r.tool) : [];
    return { ...row, state: rowState(members), members, allow, ask, needsReview, off, reviewAsk, wasAsk, switchedOff };
  });
}
