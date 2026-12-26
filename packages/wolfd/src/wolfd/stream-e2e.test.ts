/**
 * End to end: ScriptedEngine -> WolfServer -> wolfApi.watchTurn (snapshots in order) -> the console's thread reducer.
 * The view must finish with the full stored text, even when the provider restreamed or diverged.
 */
import { wolfApi, type WolfApi } from "./testing/v1-helpers.js";
import { afterEach, describe, expect, it } from "vitest";
import { type SnapshotEvent, type ThreadEvent } from "@wolfpack/client";
import { ScriptedEngine } from "./testing/scripted-engine.js";
import { WolfServer } from "./server.js";

const servers: WolfServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

// The reducer lives in the console app (outside this package's rootDir): load it dynamically.
const consoleSrc = "../../../../apps/console/src";
const load = (p: string) => import(/* @vite-ignore */ `${consoleSrc}/${p}`);

async function runThroughView(engine: ScriptedEngine): Promise<{ viewText: string; stored: string }> {
  const server = new WolfServer({ name: "w", conversation: engine });
  servers.push(server);
  await server.attach();
  const url = await server.listen();
  const client = wolfApi(url);
  const { emptyThreadView, reduceThread } = await load("systems/thread/model/index.ts");
  const thread = (await client.listThreads("w"))[0];
  await client.submit(thread.id, "hi");
  // A snapshot is reported the instant the client reads it, between yielded events: fold both in arrival order.
  let view = emptyThreadView;
  const fold = (e: ThreadEvent | SnapshotEvent) => {
    view = reduceThread(view, e);
  };
  for await (const e of client.watchTurn(thread.id, { onSnapshot: fold })) fold(e);
  const detail = await client.getThread(thread.id);
  const text = (ms: { role: string; text: string }[]) =>
    ms
      .filter((m) => m.role === "assistant")
      .map((m) => m.text)
      .join("");
  return { viewText: text(view.messages), stored: text(detail.messages) };
}

describe("live view end to end", () => {
  it("a restreamed head and an unstreamed tail: the view ends with the full stored text", async () => {
    const engine = new ScriptedEngine({ delayMs: 10, script: [{ kind: "text", text: "MIDDLE-" }] });
    engine.restreamNext("HEAD-", "TAIL");
    const { viewText, stored } = await runThroughView(engine);
    expect(stored).toBe("HEAD-MIDDLE-TAIL");
    expect(viewText).toBe(stored);
  });

  it("a diverged final: the snapshot frame replaces the stale text in the view", async () => {
    const engine = new ScriptedEngine({ delayMs: 10, script: [{ kind: "text", text: "abandoned partial" }] });
    engine.divergeNextFinal("the real answer");
    const { viewText, stored } = await runThroughView(engine);
    expect(stored).toBe("the real answer");
    expect(viewText).toBe(stored);
  });
});
