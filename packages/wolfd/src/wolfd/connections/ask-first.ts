import type { ToolContext, ToolResult } from "@wolfpack/engine/extension";
import type { ListedTool } from "@wolfpack/gateway";
import type { ConnectionRulesResponse } from "@wolfpack/protocol";
import { loadThreads } from "../threads/threads.js";
import type { Connections } from "./connections.js";
import { ToolAskRefused, type ToolAskContext, type ToolAskPort } from "./tool-asks.js";

type Service = ConnectionRulesResponse["connections"][number];

export const NEEDS_OK = "needs the owner's OK for every call";

export const rulesOf = ({ allow, ask = [] }: Service) => [
  ...allow.filter((r) => !ask.some((a) => a.tool === r.tool)).map((r) => ({ ...r, ask: false })),
  ...ask.map((r) => ({ ...r, ask: true })),
];

export type AskFirst = (s: Service, tool: ListedTool, args: Record<string, unknown>, c: ToolContext) => Promise<[ToolResult, string]>;

export interface AskFirstDeps {
  den: string;
  asks: { port(context: ToolAskContext): ToolAskPort };
  connections: Pick<Connections, "connection" | "credential">;
  log: (line: string) => void;
}

const answer = (text: string, isError: boolean): ToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });

export function createAskFirst(d: AskFirstDeps): AskFirst {
  return async (s, tool, args, c) => {
    const held = d.connections.connection(s.id);
    const credential = d.connections.credential(s.id);
    if (!held || !credential) return [answer("Not sent: the service was disconnected or its key changed.", true), "refused"];
    const stopped = (): [ToolResult, string] => [answer("Not sent: the turn was stopped.", true), "stopped"];
    let filing = false;
    try {
      const own = await c.conversation?.classify();
      if (c.signal?.aborted) return stopped();
      // A subagent's answer goes to the thread that owns it. No record: the home thread.
      const owner = String(own?.kind === "task" ? own.ownerConversationId : c.conversationId);
      const thread = loadThreads(d.den).find((t) => t.conversationId === owner)?.id;
      const tokens = (await credential.tokens?.()) ?? [];
      const port = d.asks.port({
        service: s.service,
        origin: held.origin,
        definitionHash: tool.hash,
        credentialGeneration: credential.generation,
        key: [credential.key, ...tokens],
        thread,
      });
      const request = { connectionId: s.id, tool: tool.name, args, summary: `Call ${tool.name} on ${s.service}`, emailGuests: false };
      filing = true;
      return [answer((await port.file(request)).message, false), "asked"];
    } catch (e) {
      if (!filing && c.signal?.aborted) return stopped();
      if (e instanceof ToolAskRefused) return [answer(e.message.startsWith("Not ") ? e.message : `Not run: ${e.message}.`, true), "not_filed"];
      // A status means the hub's own refusal, in its words; anything else may name a local path.
      if (typeof (e as { status?: unknown }).status === "number") return [answer(`Not run: the hub refused it: ${(e as Error).message}`, true), "not_filed"];
      d.log(`connections: a call could not be filed (${e instanceof Error ? e.name : "error"})`);
      return [answer("Not run: the request could not be filed; see the wolf's log.", true), "not_filed"];
    }
  };
}
