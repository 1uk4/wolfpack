import { EventEmitter } from "node:events";
import { createServer, get, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChangeEvent } from "@wolfpack/workspaces";
import { HttpError } from "../http-error.js";
import {
  WS_EVENTS_BLOCKED_CLOSE_MS,
  WS_EVENTS_KEEPALIVE_MS,
  WS_EVENTS_GRACE_MS,
  createWorkspaceEvents,
  type WorkspaceEventsTimers,
} from "./workspace-events.js";

/** A manual clock: timers fire only when the test advances time. */
function fakeClock() {
  let t = 1_000_000;
  let id = 0;
  const q = new Map<number, { at: number; fn: () => void; every?: number }>();
  const timers: WorkspaceEventsTimers = {
    setTimeout: (fn, ms) => {
      q.set(++id, { at: t + ms, fn });
      return id;
    },
    clearTimeout: (h) => void q.delete(h as number),
    setInterval: (fn, ms) => {
      q.set(++id, { at: t + ms, fn, every: ms });
      return id;
    },
    clearInterval: (h) => void q.delete(h as number),
  };
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = [...q.entries()].filter(([, e]) => e.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [k, e] = next;
      t = e.at;
      if (e.every) e.at += e.every;
      else q.delete(k);
      e.fn();
    }
    t = end;
  };
  return { now: () => t, timers, advance };
}

let server: Server;
let port: number;
let clock: ReturnType<typeof fakeClock>;
let tracker: Set<(ev: ChangeEvent) => void>;
let branchL: Set<(root: string) => void>;
let events: ReturnType<typeof createWorkspaceEvents>;
let open: IncomingMessage[];
let knownSets: Set<string> | undefined; // undefined: every set is known

beforeEach(async () => {
  clock = fakeClock();
  tracker = new Set();
  branchL = new Set();
  open = [];
  knownSets = undefined;
  events = createWorkspaceEvents({
    boot: "b00t",
    now: clock.now,
    timers: clock.timers,
    sets: () => [{ setId: "s1", version: 3 }],
    changes: {
      getSet: (id) => (knownSets && !knownSets.has(id) ? undefined : { threadId: "w/home" }),
      on: (_e, fn) => {
        tracker.add(fn);
        return () => tracker.delete(fn);
      },
    },
    branches: {
      on: (_e, fn) => {
        branchL.add(fn);
        return () => branchL.delete(fn);
      },
    },
  });
  server = createServer((req, res) => {
    try {
      events.subscribe(req, res);
    } catch (e) {
      res.writeHead(e instanceof HttpError && e.code === "rate_limited" ? 429 : 500).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  for (const r of open) r.destroy();
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const tick = () => new Promise((r) => setTimeout(r, 25));

/** Open a stream; `text()` is everything received so far. */
async function connect(lastEventId?: string) {
  let body = "";
  const res = await new Promise<IncomingMessage>((resolve) => {
    const req = get({ host: "127.0.0.1", port, path: "/", headers: lastEventId ? { "last-event-id": lastEventId } : {} }, resolve);
    req.on("error", () => {});
  });
  open.push(res);
  res.on("data", (c: Buffer) => {
    body += c.toString();
  });
  res.on("error", () => {});
  await tick();
  const frames = () =>
    body
      .split("\n\n")
      .filter((f) => f.includes("data: "))
      .map((f) => ({ id: /^id: (.*)$/m.exec(f)?.[1], ev: JSON.parse(/^data: (.*)$/m.exec(f)![1]!) as Record<string, unknown> }));
  return {
    res,
    status: res.statusCode,
    frames,
    close: async () => {
      res.destroy();
      await tick();
    },
  };
}
const edit = (setId: string, path: string, version: number) => {
  for (const l of tracker) l({ setId, paths: [path], version });
};
const changes = (c: Awaited<ReturnType<typeof connect>>) => c.frames().filter((f) => f.ev.type === "workspace.change");

describe("workspace event stream", () => {
  it("says hello with the current sets, then folds ten edits in one window into one event", async () => {
    const c = await connect();
    expect(c.frames()[0]!.ev).toEqual({ type: "hello", boot: "b00t", sets: [{ setId: "s1", version: 3 }] });
    for (let i = 1; i <= 10; i++) edit("s1", `f${i}.ts`, 3 + i);
    clock.advance(499);
    await tick();
    expect(changes(c)).toHaveLength(0);
    clock.advance(1);
    await tick();
    const got = changes(c);
    expect(got).toHaveLength(1);
    expect(got[0]!.ev).toMatchObject({
      type: "workspace.change",
      setId: "s1",
      threadId: "w/home",
      truncated: false,
      version: 13,
      paths: Array.from({ length: 10 }, (_, i) => `f${i + 1}.ts`),
    });
  });

  it("sends at most one event per 500 ms to a stream, however many sets change", async () => {
    const c = await connect();
    clock.advance(600);
    for (const s of ["a", "b", "c"]) edit(s, "x", 1);
    clock.advance(500);
    await tick();
    expect(changes(c).map((f) => f.ev.setId)).toEqual(["a"]);
    clock.advance(500);
    await tick();
    expect(changes(c).map((f) => f.ev.setId)).toEqual(["a", "b"]);
    clock.advance(500);
    await tick();
    expect(changes(c).map((f) => f.ev.setId)).toEqual(["a", "b", "c"]);
  });

  it("resumes after Last-Event-ID with only the events it missed", async () => {
    const keep = await connect();
    edit("s1", "one.ts", 1);
    clock.advance(500);
    edit("s1", "two.ts", 2);
    clock.advance(500);
    await tick();
    const [first] = changes(keep);
    const resumed = await connect(first!.id);
    expect(resumed.frames().map((f) => f.ev)).toMatchObject([{ type: "workspace.change", paths: ["two.ts"] }]);
  });

  it("answers resync, then hello, for an id from another boot or one the ring no longer holds", async () => {
    const keep = await connect();
    for (let i = 0; i < 300; i++) {
      edit(`s${i}`, "x", 1);
      clock.advance(500);
    }
    await tick();
    const old = await connect("b00t:1");
    expect(old.frames().map((f) => f.ev.type)).toEqual(["resync", "hello"]);
    const other = await connect("zzzz:5");
    expect(other.frames().map((f) => f.ev.type)).toEqual(["resync", "hello"]);
    expect(keep.status).toBe(200);
  });

  it("refuses the ninth subscriber with 429", async () => {
    for (let i = 0; i < 8; i++) expect((await connect()).status).toBe(200);
    expect((await connect()).status).toBe(429);
  });

  it("keeps no tracker or branch listener once the last client is gone", async () => {
    const a = await connect();
    const b = await connect();
    expect([tracker.size, branchL.size]).toEqual([1, 1]);
    await a.close();
    expect(tracker.size).toBe(1);
    await b.close();
    expect(events.subscribers()).toBe(0);
    clock.advance(WS_EVENTS_GRACE_MS - 1);
    expect([tracker.size, branchL.size]).toEqual([1, 1]);
    clock.advance(1);
    expect([tracker.size, branchL.size]).toEqual([0, 0]);
  });

  it("resumes cheaply when the only client reconnects inside the grace period", async () => {
    const a = await connect();
    edit("s1", "one.ts", 1);
    clock.advance(500);
    await tick();
    const [seen] = changes(a);
    await a.close();
    edit("s1", "two.ts", 2); // while nobody listens, still recorded
    clock.advance(1000);
    const again = await connect(seen!.id);
    expect(again.frames().map((f) => f.ev)).toMatchObject([{ type: "workspace.change", paths: ["two.ts"] }]);
    expect(tracker.size).toBe(1);
    clock.advance(WS_EVENTS_GRACE_MS * 2);
    expect(tracker.size).toBe(1); // the new subscriber cancelled the release
  });

  it("drops a change for a set the tracker does not know", async () => {
    const c = await connect();
    knownSets = new Set(["s1"]);
    edit("ghost", "x.ts", 1);
    edit("s1", "y.ts", 1);
    clock.advance(500);
    await tick();
    expect(changes(c).map((f) => [f.ev.setId, f.ev.threadId])).toEqual([["s1", "w/home"]]);
  });

  it("reports a branch tree update", async () => {
    const c = await connect();
    for (const l of branchL) l("/repo");
    clock.advance(500);
    await tick();
    expect(c.frames().at(-1)!.ev).toMatchObject({ type: "workspace.branches", root: "/repo" });
  });
});

/** A response whose write() backs up until the test drains it. */
function fakeRes() {
  const res = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    full: false,
    out: [] as string[],
    statusCode: 0,
  }) as unknown as EventEmitter & {
    destroyed: boolean;
    writableEnded: boolean;
    full: boolean;
    out: string[];
    writeHead: () => void;
    destroy: () => void;
    write: (t: string) => boolean;
    end: () => void;
  };
  res.writeHead = () => {};
  res.write = (t: string) => {
    res.out.push(t);
    return !res.full;
  };
  res.destroy = () => {
    res.destroyed = true;
    res.emit("close");
  };
  res.end = () => {
    res.writableEnded = true;
    res.emit("close");
  };
  return res;
}

describe("workspace event stream backpressure", () => {
  function setup() {
    const c = fakeClock();
    const l = new Set<(ev: ChangeEvent) => void>();
    const ev = createWorkspaceEvents({
      boot: "b",
      now: c.now,
      timers: c.timers,
      sets: () => [],
      changes: {
        getSet: () => ({ threadId: "t" }),
        on: (_e, fn) => {
          l.add(fn);
          return () => l.delete(fn);
        },
      },
    });
    const res = fakeRes();
    ev.subscribe(Object.assign(new EventEmitter(), { headers: {} }) as never, res as never);
    const types = () =>
      res.out
        .join("")
        .split("\n\n")
        .filter((f) => f.includes("data: "))
        .map((f) => (JSON.parse(/^data: (.*)$/m.exec(f)![1]!) as { type: string }).type);
    return {
      c,
      l,
      ev,
      res,
      types,
      edit: (set: string) => {
        for (const f of l) f({ setId: set, paths: ["p"], version: 1 });
      },
    };
  }
  it("drops events for a client whose write backs up and sends one resync once it drains", () => {
    const t = setup();
    t.res.full = true;
    t.edit("s1");
    t.c.advance(500); // this write returns false: client is now blocked
    t.edit("s2");
    t.c.advance(500);
    t.edit("s3");
    t.c.advance(500);
    t.c.advance(WS_EVENTS_KEEPALIVE_MS); // a keepalive tick during the block is dropped too
    expect(t.res.out.filter((x) => x.startsWith(": ka"))).toEqual([]);
    expect(t.types()).toEqual(["hello", "workspace.change"]);
    t.res.full = false;
    t.res.emit("drain");
    expect(t.types()).toEqual(["hello", "workspace.change", "resync"]);
    t.edit("s4");
    t.c.advance(500);
    expect(t.types().at(-1)).toBe("workspace.change");
  });
  it("closes a client that stays blocked for 30 s", () => {
    const t = setup();
    t.res.full = true;
    t.edit("s1");
    t.c.advance(500);
    t.c.advance(WS_EVENTS_BLOCKED_CLOSE_MS - 1);
    expect(t.res.writableEnded).toBe(false);
    t.c.advance(1);
    expect(t.res.destroyed).toBe(true);
    expect(t.ev.subscribers()).toBe(0);
  });
  it("frees the slot of a stalled client so a ninth subscriber can connect", () => {
    const t = setup();
    for (let i = 0; i < 7; i++) t.ev.subscribe(Object.assign(new EventEmitter(), { headers: {} }) as never, fakeRes() as never);
    expect(() => t.ev.subscribe(Object.assign(new EventEmitter(), { headers: {} }) as never, fakeRes() as never)).toThrow(HttpError);
    t.res.full = true;
    t.edit("s1");
    t.c.advance(500);
    t.c.advance(WS_EVENTS_BLOCKED_CLOSE_MS);
    expect(() => t.ev.subscribe(Object.assign(new EventEmitter(), { headers: {} }) as never, fakeRes() as never)).not.toThrow();
  });
});
