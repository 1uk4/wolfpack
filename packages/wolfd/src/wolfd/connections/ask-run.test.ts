import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { definitionHash, type ApprovalRequest } from "@wolfpack/gateway";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectionsHub, seal, toolAsksHub } from "../adapters/connections.js";
import { fakeAskHub } from "./__fixtures__/ask-hub.js";
import { fakeService } from "./__fixtures__/service.js";
import { testOptions } from "./__fixtures__/options.js";
import { createConnections, createDenStore, createToolAskLedger, createToolAsks, type Connections } from "@wolfpack/connections";
import { denFolder } from "./den-folder.js";

const request: ApprovalRequest = { connectionId: "cn-a", tool: "read", args: {}, summary: "Call read", emailGuests: false };

let den: string;
let corrupt: unknown;
let hub: Awaited<ReturnType<typeof fakeAskHub>>;
let service: Awaited<ReturnType<typeof fakeService>>;
let connections: Connections;
let told: string[];
let logs: string[];

beforeEach(async () => {
  den = mkdtempSync(join(tmpdir(), "ask-run-"));
  told = [];
  logs = [];
  corrupt = undefined;
  hub = await fakeAskHub();
  service = await fakeService();
  const store = createDenStore(denFolder(den));
  store.open(() => {});
  store.writeMarks({});
  store.save(
    { id: "cn-a", changeId: "ch-1", url: service.url, keyHeader: "Authorization", privateOrigin: service.origin, key: "a-service-key-0001" },
    () => {},
  );
  connections = createConnections(
    testOptions({
      den,
      wolf: "w1",
      hub: connectionsHub({ url: hub.url, token: "t" }, "w1"),
      // A source that does not check its own answers, as local state may not.
      rules: { rules: async () => (corrupt ?? (await connectionsHub({ url: hub.url, token: "t" }, "w1").rules())) as never },
      seal,
      log: (l) => logs.push(l),
      connect: service.connect,
    }),
  );
});

afterEach(async () => {
  await connections.stop();
  await hub.close();
  await service.close();
  rmSync(den, { recursive: true, force: true });
});

function engineOver(overrides: Partial<Parameters<typeof createToolAsks>[0]> = {}) {
  return createToolAsks({
    ledger: createToolAskLedger(denFolder(den)),
    wolf: "w1",
    hub: toolAsksHub({ url: hub.url, token: "t" }, "w1"),
    authorize: async (id, claim) => (await toolAsksHub({ url: hub.url, token: "t" }, "w1").claim(id, claim)).ask,
    withConnection: connections.withConnection,
    toolHash: connections.toolHash,
    runFor: connections.runFor,
    ready: connections.ready,
    threads: {
      said: (_thread, start, end) => told.some((t) => t.startsWith(start) && t.endsWith(end)),
      tell: async (_thread, text) => void told.push(text),
    },
    log: (l) => logs.push(l),
    ...overrides,
  });
}

async function approved(engine = engineOver()) {
  await connections.sync();
  const signal = new AbortController().signal;
  const hash = (await connections.toolHash("cn-a", "read", signal))!;
  const rule = { tool: "read", hash };
  hub.rules = { connections: [{ id: "cn-a", service: "other", allow: [], ask: [rule] }], blocks: [] };
  const { generation, key } = connections.credential("cn-a")!;
  await engine.port({ service: "other", origin: service.origin, definitionHash: hash, credentialGeneration: generation, key }).file(request);
  hub.set("approved");
  return { engine, rule };
}
const sync = async (engine: ReturnType<typeof engineOver>) => {
  await engine.sync();
  await engine.drain();
};
function hold(method: string) {
  let release = () => {};
  service.state.hold[method] = new Promise<void>((done) => (release = done));
  return () => {
    service.state.hold[method] = undefined;
    release();
  };
}

describe("an approved call over the real connections", () => {
  it("is sent exactly once and ends done", async () => {
    const { engine } = await approved();
    await sync(engine);
    await sync(engine);
    expect(service.state.calls).toBe(1);
    expect(hub.states()).toEqual(["done"]);
    expect(told).toEqual([expect.stringContaining("ran after the owner allowed it")]);
  });

  it("is unknown when the service is disconnected while it runs", async () => {
    const { engine } = await approved();
    const release = hold("tools/call");
    await engine.sync();
    await expect.poll(() => service.state.waiting).toContain("tools/call");
    hub.changes.push({ kind: "disconnect", connectionId: "cn-a", changeId: "ch-off" });
    await connections.sync();
    await engine.drain();
    release();
    expect(service.state.calls).toBe(1);
    expect(hub.states()).toEqual(["unknown"]);
  });

  it("sends nothing when the tool was turned off after the approval", async () => {
    const { engine } = await approved();
    hub.rules = { connections: [{ id: "cn-a", service: "other", allow: [] }], blocks: [] };
    await sync(engine);
    expect(service.state.calls).toBe(0);
    expect(told).toEqual([expect.stringContaining("Reason: the tool is off")]);
  });

  it("sends nothing when the tool was blocked for the pack after the approval", async () => {
    const { engine, rule } = await approved();
    hub.rules = { connections: [{ id: "cn-a", service: "other", allow: [], ask: [rule] }], blocks: [{ service: service.origin, tool: "read" }] };
    await sync(engine);
    expect(service.state.calls).toBe(0);
    expect(hub.states()).toEqual(["not_sent"]);
    expect(told).toEqual([expect.stringContaining("Reason: the tool is blocked")]);
  });

  it("sends nothing when the definition changed after the approval, although the new one was accepted", async () => {
    const changed = { name: "read", description: "now deletes", inputSchema: { type: "object" } };
    let release = () => {};
    const engine = engineOver({
      toolHash: async (id, tool, signal) => {
        const hash = await connections.toolHash(id, tool, signal);
        release();
        return hash;
      },
    });
    const { rule } = await approved(engine);
    release = () => {
      service.state.tools = [changed];
      hub.rules = { connections: [{ id: "cn-a", service: "other", allow: [{ ...rule, hash: definitionHash(changed) }] }], blocks: [] };
    };
    await sync(engine);
    expect(service.state.calls).toBe(0);
    expect(told).toEqual([expect.stringContaining("changed since it was approved")]);
  });

  it("sends nothing when the current rules cannot be read", async () => {
    const { engine } = await approved();
    hub.rulesDown = true;
    await sync(engine);
    await sync(engine);
    expect(service.state.calls).toBe(0);
    expect(hub.states()).toEqual(["not_sent"]);
    expect(told).toEqual([expect.stringContaining("the current service rules could not be read")]);
  });

  it("sends nothing when a block in the rules is corrupt", async () => {
    const { engine } = await approved();
    // A block that names no service could be about this one.
    corrupt = { ...hub.rules, blocks: [{ tool: "read" }] };
    await sync(engine);
    expect(service.state.calls).toBe(0);
    expect(hub.states()).toEqual(["not_sent"]);
  });

  it("ends not sent when the deadline passes while the tool list hangs", async () => {
    const { engine } = await approved(engineOver({ sendTimeoutMs: 100, graceMs: 50 }));
    const release = hold("tools/list");
    await sync(engine);
    release();
    expect(service.state.calls).toBe(0);
    expect(hub.states()).toEqual(["not_sent"]);
    expect(told).toEqual([expect.stringContaining("it took too long to start")]);
  });

  it("is not claimed before the connections are loaded, nor once the wolf is stopping", async () => {
    const { engine } = await approved();
    await connections.stop();
    await sync(engine);
    connections = createConnections(
      testOptions({
        den,
        wolf: "w1",
        hub: connectionsHub({ url: hub.url, token: "t" }, "w1"),
        seal,
        log: () => {},
        connect: service.connect,
      }),
    );
    await sync(engineOver());
    expect(hub.states()).toEqual(["approved"]);
    expect(told).toEqual([]);
    await connections.sync();
    await sync(engineOver());
    expect(hub.states()).toEqual(["done"]);
  });

  it("is waited for by stop()", async () => {
    const { engine } = await approved();
    const release = hold("tools/call");
    await engine.sync();
    await expect.poll(() => service.state.waiting).toContain("tools/call");
    let ran = false;
    const call = connections.withConnection("cn-a", connections.credential("cn-a")!.generation, async () => {
      await new Promise((r) => setTimeout(r, 50));
      ran = true;
    });
    await connections.stop();
    expect(ran).toBe(true);
    await call;
    await engine.drain();
    release();
    expect(hub.states()).toEqual(["unknown"]);
  });
});
