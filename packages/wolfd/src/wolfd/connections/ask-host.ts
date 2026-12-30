import { confirmCard } from "@wolfpack/engine/turn/cards.js";
import type { Card } from "@wolfpack/protocol";
import type { ToolAsksHub } from "../ports/connections.js";
import type { ThreadRuntime } from "../threads/thread.js";
import type { Connections } from "./connections.js";
import { createToolAsks, type ToolAskContext, type ToolAskPort } from "./tool-asks.js";

const POLL_MS = 5_000;
const CALL_PREFIX = "tool-ask-";

export const isToolAskCall = (callId: string) => callId.startsWith(CALL_PREFIX);

type AskThread = Pick<ThreadRuntime, "summary" | "hasSaid" | "submit" | "raiseClassifierCard" | "closeClassifierCard">;

export interface AskHostOptions {
  den: string;
  wolf: string;
  hub: ToolAsksHub;
  connections: Pick<Connections, "withConnection" | "toolHash" | "runFor" | "ready" | "stop">;
  threads: () => ReadonlyMap<string, AskThread> | undefined;
  log: (line: string) => void;
  pollMs?: number | undefined;
}

export function createAskHost(o: AskHostOptions) {
  const raised = new Map<string, AskThread>();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopping = false;
  let failing = false;
  const log = (line: string) => o.log(`tool asks: ${line}`);
  const nameOf = (e: unknown) => (e instanceof Error ? e.name : "error");

  function threadOf(id: string | undefined): AskThread | undefined {
    const all = o.threads();
    const asked = id ? all?.get(id) : undefined;
    return asked && !("closed" in asked.summary && asked.summary.closed) ? asked : all?.get(`${o.wolf}/home`);
  }

  const engine = createToolAsks({
    den: o.den,
    wolf: o.wolf,
    hub: o.hub,
    withConnection: o.connections.withConnection,
    toolHash: o.connections.toolHash,
    runFor: o.connections.runFor,
    ready: () => !stopping && o.connections.ready(),
    threads: {
      said: (id, start, end) => threadOf(id)?.hasSaid(start, end) ?? false,
      async tell(id, text) {
        const thread = threadOf(id);
        if (!thread || stopping) throw new Error("the thread cannot be told now");
        await thread.submit(text, "followUp", [], { origin: "system" });
      },
    },
    log: o.log,
  });

  function rows(): void {
    try {
      const open = engine.open();
      for (const { id, thread } of open) {
        const at = threadOf(thread);
        const shown = raised.get(id);
        if (!at || at === shown) continue;
        shown?.closeClassifierCard(`${CALL_PREFIX}${id}`, "skipped");
        // A card needs a field. The console draws this row from the hub, and the card routes refuse an answer to it.
        const question = confirmCard({
          tool: "service_call",
          title: "Needs your OK",
          question: 'A service call is waiting for your OK. No "Allow once" button? Reload or update the console.',
        });
        const card: Card = { ...question, meta: { row: "tool-ask", askId: id } };
        at.raiseClassifierCard(`${CALL_PREFIX}${id}`, card);
        raised.set(id, at);
      }
      for (const [id, at] of raised) {
        if (open.some((e) => e.id === id)) continue;
        at.closeClassifierCard(`${CALL_PREFIX}${id}`, engine.refused(id) ? "skipped" : "answered");
        raised.delete(id);
      }
    } catch (e) {
      log(`the chat rows could not be updated (${nameOf(e)})`);
    }
  }

  function tick(): void {
    running ??= engine
      .sync()
      .then(
        () => void (failing = false),
        (e) => {
          if (!failing) log(`waiting calls could not be checked (${nameOf(e)}); retrying`);
          failing = true;
        },
      )
      .then(rows)
      .finally(() => (running = undefined));
  }

  return {
    port: (context: ToolAskContext): ToolAskPort => ({
      async file(request) {
        try {
          return await engine.port(context).file(request);
        } finally {
          rows();
        }
      },
    }),
    start(): void {
      rows();
      timer = setInterval(tick, o.pollMs ?? POLL_MS);
      timer.unref();
    },
    /** In this order: no new poll, then no running call, then what those calls still have to say. */
    async stop(): Promise<void> {
      stopping = true;
      clearInterval(timer);
      await running;
      await o.connections.stop();
      await engine.drain();
    },
  };
}
