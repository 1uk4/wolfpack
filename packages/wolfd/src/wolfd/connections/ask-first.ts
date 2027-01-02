import type { ToolContext, ToolResult } from "@wolfpack/engine/extension";
import type { ApprovalPort, ApprovalRequest, ListedTool } from "@wolfpack/gateway";
import type { ConnectionRulesResponse } from "@wolfpack/protocol";
import { loadThreads } from "../threads/threads.js";
import { ToolAskRefused, type Connections, type ToolAskContext, type ToolAskPort } from "@wolfpack/connections";

type Service = ConnectionRulesResponse["connections"][number];

export const NEEDS_OK = "needs the owner's OK for every call";

export const rulesOf = ({ allow, ask = [] }: Service) => [
  ...allow.filter((r) => !ask.some((a) => a.tool === r.tool)).map((r) => ({ ...r, ask: false })),
  ...ask.map((r) => ({ ...r, ask: true })),
];

interface Filing extends ApprovalPort {
  answered(): [ToolResult, string] | undefined;
}

export interface AskFirst {
  (s: Service, tool: ListedTool, args: Record<string, unknown>, c: ToolContext): Promise<[ToolResult, string]>;
  filing(s: Service, tool: ListedTool, c: ToolContext): Filing;
}

export interface AskFirstDeps {
  den: string;
  asks: { port(context: ToolAskContext): ToolAskPort };
  connections: Pick<Connections, "connection" | "credential">;
  log: (line: string) => void;
}

const answer = (text: string, isError: boolean): ToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) });

/** The thread a call's result goes back to: a subagent's answer goes to the thread that owns it. No record: the home thread. */
export async function askingThread(den: string, c: ToolContext): Promise<string | undefined> {
  const own = await c.conversation?.classify();
  const owner = String(own?.kind === "task" ? own.ownerConversationId : c.conversationId);
  return loadThreads(den).find((t) => t.conversationId === owner)?.id;
}

export function createAskFirst(d: AskFirstDeps): AskFirst {
  async function file(s: Service, tool: ListedTool, request: ApprovalRequest, c: ToolContext): Promise<{ id?: string; said: [ToolResult, string] }> {
    const held = d.connections.connection(s.id);
    const credential = d.connections.credential(s.id);
    if (!held || !credential) return { said: [answer("Not sent: the service was disconnected or its key changed.", true), "refused"] };
    const stopped = () => ({ said: [answer("Not sent: the turn was stopped.", true), "stopped"] as [ToolResult, string] });
    let filing = false;
    try {
      const thread = await askingThread(d.den, c);
      if (c.signal?.aborted) return stopped();
      const tokens = (await credential.tokens?.()) ?? [];
      const port = d.asks.port({
        service: s.service,
        origin: held.origin,
        definitionHash: tool.hash,
        credentialGeneration: credential.generation,
        key: [credential.key, ...tokens],
        thread,
      });
      filing = true;
      const { id, message } = await port.file(request);
      return { id, said: [answer(message, false), "asked"] };
    } catch (e) {
      if (!filing && c.signal?.aborted) return stopped();
      const not = (text: string) => ({ said: [answer(text, true), "not_filed"] as [ToolResult, string] });
      if (e instanceof ToolAskRefused) return not(e.message.startsWith("Not ") ? e.message : `Not run: ${e.message}.`);
      // A status means the hub's own refusal, in its words; anything else may name a local path.
      if (typeof (e as { status?: unknown }).status === "number") return not(`Not run: the hub refused it: ${(e as Error).message}`);
      d.log(`connections: a call could not be filed (${e instanceof Error ? e.name : "error"})`);
      return not("Not run: the request could not be filed; see the wolf's log.");
    }
  }

  const ask = async (s: Service, tool: ListedTool, args: Record<string, unknown>, c: ToolContext) => {
    const request = { connectionId: s.id, tool: tool.name, args, summary: `Call ${tool.name} on ${s.service}`, emailGuests: false };
    return (await file(s, tool, request, c)).said;
  };

  return Object.assign(ask, {
    filing(s: Service, tool: ListedTool, c: ToolContext): Filing {
      let said: [ToolResult, string] | undefined;
      return {
        answered: () => said,
        async file(request) {
          const filed = await file(s, tool, request, c);
          said = filed.said;
          if (filed.id === undefined) throw new ToolAskRefused("not filed");
          return { id: filed.id };
        },
      };
    },
  });
}
