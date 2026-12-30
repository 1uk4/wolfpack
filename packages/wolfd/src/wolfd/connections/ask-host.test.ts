import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalRequest, CallOutcome } from "@wolfpack/gateway";
import type { ToolAsk, ToolAskState } from "@wolfpack/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAskHost, type AskHostOptions } from "./ask-host.js";

const HASH = "a".repeat(64);
const DONE: CallOutcome = { status: "done", isError: false, text: "made", truncated: false };
const request: ApprovalRequest = { connectionId: "cn-test0001", tool: "add_item", args: {}, summary: "Add an item", emailGuests: false };
const context = {
  service: "other" as const,
  origin: "https://service.example",
  definitionHash: HASH,
  credentialGeneration: "gen-1",
  key: "fake-key-12345678",
  thread: "w/feat",
};
const ROW = "tool-ask-ask-1";

let den: string;
beforeEach(() => {
  vi.useFakeTimers();
  den = mkdtempSync(join(tmpdir(), "ask-host-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(den, { recursive: true, force: true });
});

function world() {
  const asks = new Map<string, ToolAsk>();
  const events: string[] = [];
  const rows: string[] = [];
  const thread = (name: string) => {
    const summary = { closed: false };
    return {
      summary,
      hasSaid: () => false,
      submit: async () => {},
      raiseClassifierCard: (callId: string) => void rows.push(`${name} raised ${callId}`),
      closeClassifierCard: (callId: string, how: string) => void rows.push(`${name} ${how} ${callId}`),
    };
  };
  const home = thread("home");
  const feat = thread("feat");
  const w = {
    events,
    rows,
    feat,
    lists: 0,
    claims: 0,
    holdList: false,
    releaseList: () => {},
    run: async (): Promise<CallOutcome> => DONE,
    set(state: ToolAskState) {
      for (const a of asks.values()) a.state = state;
    },
    host: undefined as unknown as ReturnType<typeof createAskHost>,
  };
  w.host = createAskHost({
    den,
    wolf: "w",
    pollMs: 100,
    hub: {
      async file({ action, digest }) {
        const ask: ToolAsk = { id: "ask-1", action, digest, state: "pending", filedAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-01-02T00:00:00.000Z" };
        asks.set(ask.id, ask);
        return { ask };
      },
      async list() {
        w.lists++;
        if (w.holdList) await new Promise<void>((resolve) => (w.releaseList = resolve));
        return { asks: structuredClone([...asks.values()]) };
      },
      async claim(id, { attempt }) {
        w.claims++;
        const ask = Object.assign(asks.get(id)!, { state: "sending" as const, attempt });
        return { ask: structuredClone(ask) };
      },
      async report() {
        events.push("reported");
      },
    },
    connections: {
      withConnection: async (_id, _generation, fn) => fn(new AbortController().signal),
      toolHash: async () => HASH,
      runFor: () => () => w.run(),
      ready: () => true,
      stop: async () => void events.push("connections stopped"),
    },
    threads: () =>
      new Map([
        ["w/home", home],
        ["w/feat", feat],
      ]) as unknown as ReturnType<AskHostOptions["threads"]>,
    log: () => {},
  });
  return w;
}

async function filed() {
  const w = world();
  await w.host.port(context).file(request);
  return w;
}
const polls = (n: number) => vi.advanceTimersByTimeAsync(n * 100);

describe("stopping the wolf", () => {
  it("claims nothing once it has begun, and stops the connections after the running poll", async () => {
    const w = await filed();
    w.set("approved");
    w.holdList = true;
    w.host.start();
    await polls(5);
    expect(w.lists).toBe(1);
    const stopped = w.host.stop();
    await polls(5);
    expect(w.events).toEqual([]);
    w.releaseList();
    await stopped;
    await polls(5);
    expect([w.claims, w.lists]).toEqual([0, 1]);
    expect(w.events).toEqual(["connections stopped"]);
  });

  it("waits, after stopping the connections, for what a running call still has to say", async () => {
    const w = await filed();
    w.set("approved");
    let release = () => {};
    w.run = () => new Promise((resolve) => (release = () => resolve(DONE)));
    w.host.start();
    await polls(1);
    const stopped = w.host.stop().then(() => w.events.push("stopped"));
    await polls(1);
    expect(w.events).toEqual(["connections stopped"]);
    release();
    await stopped;
    expect(w.events).toEqual(["connections stopped", "reported", "stopped"]);
  });
});

describe("the chat row", () => {
  it.each([
    ["approved", "answered"],
    ["declined", "skipped"],
  ] as const)("of a request that is %s closes as %s", async (state, how) => {
    const w = await filed();
    w.host.start();
    w.set(state);
    await polls(2);
    expect(w.rows).toEqual([`feat raised ${ROW}`, `feat ${how} ${ROW}`]);
    await w.host.stop();
  });

  it("is in the home thread when the asking thread is closed", async () => {
    const w = world();
    w.feat.summary.closed = true;
    await w.host.port(context).file(request);
    expect(w.rows).toEqual([`home raised ${ROW}`]);
  });

  it("moves to the home thread at the next poll when its thread closes", async () => {
    const w = await filed();
    w.host.start();
    w.feat.summary.closed = true;
    await polls(3);
    expect(w.rows).toEqual([`feat raised ${ROW}`, `feat skipped ${ROW}`, `home raised ${ROW}`]);
    await w.host.stop();
  });
});
