import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActivityPublisher } from "./activity/activity-publisher.js";
import { afterEach, expect, it } from "vitest";
import { healthShapeProblems } from "@wolfpack/protocol/testing";
import { ScriptedEngine } from "./testing/scripted-engine.js";
import { WolfServer } from "./server.js";

const servers: WolfServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
});

it("wolfd answers GET /healthz without a token, with service, version, uptime, event-loop lag and its process id", async () => {
  const s = new WolfServer({ name: "w", conversation: new ScriptedEngine({ delayMs: 1, id: "900" }) });
  servers.push(s);
  await s.attach();
  const res = await fetch(`${await s.listen()}/healthz`);
  expect(res.status).toBe(200);
  const b = (await res.json()) as { wolf: string; postStartRejections: number };
  expect(b.postStartRejections).toBe(0);
  expect(res.headers.get("x-wolfd-pid")).toBe(String(process.pid)); // workerd sums this process tree's memory and CPU for the Pack panel
  expect(b).not.toHaveProperty("threads"); // activity lane off: no thread presence is offered
  expect(
    healthShapeProblems(b, "wolfd", `${(JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version}-dev`),
  ).toEqual([]); // unstamped checkout: <package.json>-dev
  expect(b.wolf).toBe("w");
});

it("healthz lists an idle thread's focus for presence, with since in ms", async () => {
  const den = mkdtempSync(join(tmpdir(), "wolfd-health-"));
  const activity = { emit() {}, stop: async () => {} } as unknown as ActivityPublisher;
  const s = new WolfServer({ name: "w", den, activity, conversation: new ScriptedEngine({ delayMs: 1, id: "900" }) });
  servers.push(s);
  await s.attach();
  const url = await s.listen();
  expect((await fetch(`${url}/v1/threads/${encodeURIComponent("w/home")}/focus`, { method: "PUT", body: JSON.stringify({ workspace: "demo" }) })).status).toBe(
    200,
  );
  const b = (await (await fetch(`${url}/healthz`)).json()) as {
    threads: { id: string; focus?: { workspace: string; itemId: string | null; since: number } }[];
  };
  const home = b.threads.find((t) => t.id === "w/home");
  expect(home?.focus).toMatchObject({ workspace: "demo", itemId: null });
  expect(home?.focus?.since).toBeGreaterThan(1_700_000_000_000);
  rmSync(den, { recursive: true, force: true });
});
