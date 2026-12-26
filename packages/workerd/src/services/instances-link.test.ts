/** workspace.instances on the worker link: old-hub gating, debounce and ordering. A stub hub speaks just enough of the link to welcome a worker. */
import { afterEach, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { LINK_PROTOCOL_VERSION, type ReportedInstance } from "@wolfpack/protocol";
import { HubLink } from "../adapters/link.js";
import { until } from "../testing/helpers.js";

const cleanup: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const row = (workspace: string): ReportedInstance => ({ workspace, wolf: "alpha", path: `/w/${workspace}` });

async function stubHub(welcomeInstances: boolean) {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((r) => wss.once("listening", r));
  const got: Array<{ t: string; instances?: ReportedInstance[] }> = [];
  wss.on("connection", (ws) => {
    ws.on("message", (d) => {
      const f = JSON.parse(d.toString());
      got.push(f);
      if (f.t === "hello")
        ws.send(
          JSON.stringify({
            t: "welcome",
            v: LINK_PROTOCOL_VERSION,
            heartbeatMs: 60_000,
            deadAfterMs: 120_000,
            ...(welcomeInstances ? { instances: true } : {}),
          }),
        );
    });
  });
  cleanup.push(
    () =>
      new Promise<void>((r) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => r());
      }),
  );
  const port = (wss.address() as { port: number }).port;
  const frames = () => got.filter((f) => f.t === "workspace.instances").map((f) => f.instances);
  return { url: `http://127.0.0.1:${port}`, got, frames };
}
async function link(url: string, instances: () => Promise<ReportedInstance[]>, debounce = 1) {
  const l = new HubLink({ hubUrl: url, token: "t", hostId: "box", wolves: () => [], instances, instancesDebounceMs: debounce });
  cleanup.push(() => l.stop());
  l.start();
  await until(() => l.status().state === "online", 5000, "online");
  return l;
}

it("never sends workspace.instances to a hub whose welcome lacks the instances flag", async () => {
  const hub = await stubHub(false);
  const l = await link(hub.url, async () => [row("wp")]);
  await l.reportInstances(true);
  await sleep(50);
  expect(hub.got.some((f) => f.t === "workspace.instances")).toBe(false);
});

it("reports once after the debounce for a burst of changes, and the newest computation wins over a slower older one", async () => {
  const hub = await stubHub(true);
  let n = 0;
  const l = await link(hub.url, async () => {
    const call = ++n; // call 1 is the welcome report
    if (call === 2) {
      await sleep(80);
      return [row("old")];
    }
    return call === 1 ? [] : [row("new")];
  });
  await until(() => hub.frames().length === 1, 5000, "welcome report");
  void l.reportInstances(); // debounce fires -> call 2 starts, slow
  await sleep(20);
  void l.reportInstances(); // call 3: fast and newer
  await sleep(250);
  expect(hub.frames()).toEqual([[], [row("new")]]);
  expect(n).toBe(3);
});
