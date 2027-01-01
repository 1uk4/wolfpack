// The process ship-crash.integration.test.ts kills: the installed extension with a fake model, against the test's hub.
import { createFocusStore } from "@wolfpack/memory";
import createExtension from "../durable.js";

const [den, mode, dieAt] = process.argv.slice(2) as [string, "ship" | "start", string?];
const die = () => process.kill(process.pid, "SIGKILL");

const engine = {
  call: async (step: string, _schema: unknown, req: { prompt: string }) => {
    if (step === "workLog") return { lines: [{ kind: "change", text: "did the thing", from: ["o1"] }] };
    if (step !== "workDistill") return { lines: [] };
    if (dieAt === "model") die();
    // Not answered yet when the process dies after its reply.
    if (dieAt === "reply") await new Promise(() => {});
    const task = /work-w-\w+/.exec(req.prompt)![0];
    // Worded differently the second time, as a model would.
    const decision = mode === "ship" ? `decided for ${task}` : `a decision on ${task}, reworded`;
    return { lines: [{ group: "Decisions", text: decision }, { group: "Changes", text: `summary of ${task}` }] };
  },
  usage: { summarize: () => ({}) },
};

const ext = createExtension({ workLog: "append", tasks: { engine: () => engine, shipCatchUpMs: 10 } } as never, {
  wolfDen: den,
  wolfName: "howler",
  domains: ["w"],
  wolfConfig: {},
  capabilities: {},
} as never);

if (mode === "ship") {
  createFocusStore(den).setForConversation(1, { itemId: "work-w-T", workspace: "w", since: "now", featureId: "work-w-F" });
  await ext.tools!.find((t) => t.name === "task_done")!.execute({}, { cwd: den, wolfDen: den, wolfName: "howler", conversationId: 1 } as never);
  if (dieAt === "reply") die();
} else ext.onEngineReady?.({} as never);
setInterval(() => {}, 1000);
