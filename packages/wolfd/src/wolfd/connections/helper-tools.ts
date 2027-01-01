/** What the wolf's service tools do for connections held by the locked helper, and the words both paths share. */
import type { ToolContext, ToolResult } from "@wolfpack/engine/extension";
import type { ListedTool } from "@wolfpack/gateway";
import { oneLine, outside } from "@wolfpack/connections";
import { NEEDS_OK } from "./ask-first.js";
import type { HelperAccess, HelperOutcome, HelperService } from "./helper-access.js";
import type { HelperAsks } from "./helper-asks.js";

export const say = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
});
export const fail = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

export const OFF = (tool: string) => `Not sent: ${JSON.stringify(tool)} is not switched on: switched off by the owner.`;
export const CHANGED = "changed since the owner allowed it, so it is off until the owner reviews it";
export const UNAVAILABLE = "the service no longer lists it";
export const BLOCKED = "blocked for the whole pack";
/** What the pack blocks of one service. */
export type Blocked = string[] | "all";
export const isBlocked = (blocked: Blocked, tool: string) => blocked === "all" || blocked.includes(tool);
export const MAY_HAVE_HAPPENED = "it may have happened; don't repeat it blindly. Check the result first.";
/** As far as a tool list is read: the helper takes no more tools from a service than these pages hold. */
const LIST_PAGES = 10;
const HELD = "key held by the helper on this computer";
const HELPER_GOOGLE =
  "Google sign-in is not supported for connections held by the helper yet; tell the owner, who can do this themself or connect Google without the helper";

/** The answer of a call the service has run. */
export function doneResult(o: { text: string; isError: boolean; truncated: boolean }): ToolResult {
  const body = outside(o.text);
  const notes = [
    o.isError ? "Done: the service answered with an error." : "Done.",
    ...(o.truncated || body.cut ? ["The result is cut. The rest cannot be fetched: call again asking for less."] : []),
  ];
  const text = `${notes.join(" ")}\n${body.text}`;
  return o.isError ? fail(text) : say(text);
}

export interface HelperToolsDeps {
  helper: () => HelperAccess;
  /** Files the calls of Ask first tools; without it they cannot be asked for. */
  asks?: Pick<HelperAsks, "file"> | undefined;
  /** The hub's blocks, when they can be read: they only narrow what the helper allows. */
  blocks: (s: HelperService) => Promise<Blocked>;
  summary: (tool: ListedTool) => string;
  pageText: (head: string, lines: string[], part: string | undefined) => ToolResult;
  schemaView: (id: string, tool: ListedTool, part: string | undefined, ask: boolean, c: ToolContext) => Promise<ToolResult>;
  ready: (id: string, tool: ListedTool, input: unknown, noted: boolean, c: ToolContext) => Promise<[ToolResult, string] | undefined>;
}

export function createHelperTools(d: HelperToolsDeps) {
  const heldLabel = (s: HelperService) => `${s.service} (${s.kind}, ${s.origin}; ${HELD})`;

  /** The line of a service in the list of services. */
  function heldLine(s: HelperService, blocked: Blocked): string {
    const on = s.tools.filter((t) => t.mode !== "off" && !isBlocked(blocked, t.tool)).length;
    const state = s.kind === "google" ? HELPER_GOOGLE : blocked === "all" ? BLOCKED : `${on} tools switched on`;
    return `- ${heldLabel(s)}: ${state}`;
  }

  /** Why the pack's blocks or the helper's list already show that a tool will not run. */
  function heldRefusal(s: HelperService, name: string, blocked: Blocked): string | undefined {
    if (isBlocked(blocked, name)) return `Not sent: ${JSON.stringify(name)} is ${BLOCKED}.`;
    if (s.kind === "google") return `Not sent: ${HELPER_GOOGLE}.`;
    const mode = s.tools.find((t) => t.tool === name)?.mode;
    return mode === "allow" || mode === "ask" ? undefined : OFF(name);
  }

  /** The tool as the helper has it now, asked for again before every call. */
  async function heldTool(
    s: HelperService,
    name: string,
    blocked: Blocked,
    signal: AbortSignal | undefined,
  ): Promise<{ why: string } | { why?: undefined; tool: ListedTool; ask: boolean }> {
    const early = heldRefusal(s, name, blocked);
    if (early) return { why: early };
    const answer = await d.helper().tools(s.service, name, 0, signal);
    if ("why" in answer) return { why: `Not sent: ${answer.why}.` };
    const record = answer.tools.find((t) => t.tool === name);
    const why = !record ? UNAVAILABLE : record.changed ? CHANGED : undefined;
    if (why) return { why: `Not sent: ${JSON.stringify(name)}: ${why}.` };
    const now = heldRefusal({ ...s, tools: [record!] }, name, blocked);
    if (now) return { why: now };
    if (!record!.inputSchema)
      return {
        why: `Not sent: the schema of ${JSON.stringify(name)} is too large to show, so it cannot be called.`,
      };
    return {
      ask: record!.mode === "ask",
      tool: {
        name,
        hash: record!.definition,
        definition: {
          name,
          description: record!.description,
          inputSchema: record!.inputSchema,
        },
      },
    };
  }

  async function heldToolList(s: HelperService, blocked: Blocked, part: string | undefined, signal: AbortSignal | undefined): Promise<ToolResult> {
    if (s.kind === "google") return say(`${heldLabel(s)}: ${HELPER_GOOGLE}.`);
    if (blocked === "all") return say(`${heldLabel(s)} is ${BLOCKED}.`);
    const ruled = s.tools.filter((t) => t.mode !== "off");
    const wanted = new Set(ruled.filter((t) => !blocked.includes(t.tool)).map((t) => t.tool));
    const records = new Map<string, { changed?: true | undefined; description: string }>();
    for (let from: number | undefined = 0, page = 0; from !== undefined && wanted.size && page < LIST_PAGES; page++) {
      const answer = await d.helper().tools(s.service, undefined, from, signal);
      if ("why" in answer) return fail(`${heldLabel(s)} cannot be used now: ${answer.why}.`);
      for (const record of answer.tools) if (wanted.delete(record.tool)) records.set(record.tool, record);
      from = answer.next !== undefined && answer.next > from ? answer.next : undefined;
    }
    const on: string[] = [];
    const not: string[] = [];
    for (const { tool, mode } of ruled) {
      const record = records.get(tool);
      const why = blocked.includes(tool)
        ? BLOCKED
        : !record
          ? UNAVAILABLE
          : record.changed
            ? CHANGED
            : oneLine(tool) !== tool
              ? "its name has unusual characters"
              : "";
      if (why) not.push(`- ${oneLine(tool)}: not callable, ${why}`);
      else
        on.push(`- ${tool}: ${mode === "ask" ? `(${NEEDS_OK}) ` : ""}${d.summary({ name: tool, hash: "", definition: { description: record!.description } })}`);
    }
    return d.pageText(`${heldLabel(s)}: ${on.length} tools can be called, ${not.length} switched on but not callable.`, [...on, ...not], part);
  }

  async function heldDescribe(s: HelperService, name: string | undefined, part: string | undefined, c: ToolContext): Promise<ToolResult> {
    const blocked = await d.blocks(s);
    if (!name) return heldToolList(s, blocked, part, c.signal);
    const found = await heldTool(s, name, blocked, c.signal);
    return found.why === undefined ? d.schemaView(s.service, found.tool, part, found.ask, c) : fail(found.why);
  }

  function heldOutcome(o: HelperOutcome): ToolResult {
    if (o.status === "refused") return fail(`Not sent: ${o.why}.`);
    if (o.status === "unknown") return fail(`UNKNOWN: ${MAY_HAVE_HAPPENED}`);
    return doneResult(o);
  }

  async function heldCall(s: HelperService, name: string, input: unknown, c: ToolContext): Promise<[ToolResult, string]> {
    const found = await heldTool(s, name, await d.blocks(s), c.signal);
    if (found.why !== undefined) return [fail(found.why), "refused"];
    // A request only files, so nothing is noted as being sent.
    const notReady = await d.ready(s.service, found.tool, input, !found.ask, c);
    if (notReady) return notReady;
    if (found.ask) return d.asks ? d.asks.file(s.service, name, input, c) : [fail("Not sent: asking the owner is not available on this wolf."), "refused"];
    const o = await d.helper().call(s.service, name, input, c.signal);
    return [heldOutcome(o), o.status];
  }

  return { heldLine, heldDescribe, heldCall };
}
