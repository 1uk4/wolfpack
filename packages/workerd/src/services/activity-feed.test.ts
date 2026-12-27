/** Activity lane -> outbox -> hub (work-wolfpack-XtkCZpn, F12 task 6). Most tests use a stub hub that dedupes by Idempotency-Key; the last one runs the real hubd (F11 dedupe by event id). */
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, createTokenStore } from "@wolfpack/hubd";
import { feedActivity } from "./activity-feed.js";
import { Outbox, flushOutbox, httpOutboxSender } from "./outbox.js";

const temps: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  temps.push(d);
  return d;
};
const ev = (id: string, verb = "shipped") => ({ v: 1, id, pack: "", ts: 1_700_000_000_000, ttlMs: 60_000, actor: { kind: "wolf", wolf: "alpha" }, verb });
const drop = (kbOps: string, id: string, e: unknown = ev(id)) => {
  const lane = join(kbOps, "activity", "alpha");
  mkdirSync(lane, { recursive: true });
  writeFileSync(join(lane, `${id}.json`), JSON.stringify(e));
};

/** A hub that applies each event once per Idempotency-Key; `loseAck` makes it apply and then drop the connection. */
async function stubHub() {
  const applied: string[] = [];
  const seen = new Set<string>();
  const state = { loseAck: 0 };
  const srv = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const key = String(req.headers["idempotency-key"]);
      if (!seen.has(key)) {
        seen.add(key);
        for (const e of (JSON.parse(raw) as { events: { id: string }[] }).events) applied.push(e.id);
      }
      if (state.loseAck > 0) {
        state.loseAck--;
        req.socket.destroy();
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  servers.push(srv);
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  return { applied, state, url };
}

describe("activity feed", () => {
  it("queues a lane event under its own id and clears the lane; the same file seen again adds nothing", () => {
    const kbOps = tmp("act-ops-");
    const outbox = new Outbox(tmp("act-box-"));
    drop(kbOps, "ev-1");
    expect(feedActivity(kbOps, ["alpha"], outbox).queued).toBe(1);
    expect(readdirSync(join(kbOps, "activity", "alpha"))).toEqual([]);
    drop(kbOps, "ev-1"); // crash between enqueue and unlink, then the file is seen again
    feedActivity(kbOps, ["alpha"], outbox);
    const items = outbox.list();
    expect(items.map((i) => [i.id, i.type, i.method, i.path])).toEqual([["ev-1", "activity", "POST", "/v1/activity"]]);
    expect((items[0]!.body as { events: { id: string }[] }).events.map((e) => e.id)).toEqual(["ev-1"]);
  });

  it("leaves a file that is not a valid event in place", () => {
    const kbOps = tmp("act-ops-");
    const outbox = new Outbox(tmp("act-box-"));
    drop(kbOps, "bad-1", { nonsense: true });
    expect(feedActivity(kbOps, ["alpha"], outbox).skipped).toBe(1);
    expect(outbox.list()).toEqual([]);
    expect(existsSync(join(kbOps, "activity", "alpha", "bad-1.json"))).toBe(true);
  });

  it("arrives once after an outage and a lost ack, in order, with the same id after a restart", async () => {
    const kbOps = tmp("act-ops-");
    const boxDir = tmp("act-box-");
    const hub = await stubHub();
    for (const id of ["ev-1", "ev-2", "ev-3"]) drop(kbOps, id);
    feedActivity(kbOps, ["alpha"], new Outbox(boxDir));

    const offline = httpOutboxSender({ hubUrl: "http://127.0.0.1:1", token: "t" }); // hub down
    let t = Date.now();
    expect((await flushOutbox(new Outbox(boxDir), offline, { now: () => t })).done).toBe(0);

    const send = httpOutboxSender({ hubUrl: hub.url, token: "t" });
    hub.state.loseAck = 1; // the hub applies ev-1 and the ack is lost
    t += 3_600_000;
    await flushOutbox(new Outbox(boxDir), send, { now: () => t }); // a restarted workerd reads the same files
    expect(hub.applied).toEqual(["ev-1"]);
    t += 3_600_000;
    await flushOutbox(new Outbox(boxDir), send, { now: () => t });
    expect(hub.applied).toEqual(["ev-1", "ev-2", "ev-3"]);
    expect(new Outbox(boxDir).list()).toEqual([]);
  });

  it("real hub: a replayed activity batch is stored once, also across a hub restart", async () => {
    const dataDir = tmp("act-hub-");
    let hub = await createHubServer({ dataDir, port: 0, authPollMs: 30, kbPollMs: 0, kbSettleMs: -1 });
    try {
      const tokens = createTokenStore(dataDir);
      const tok = tokens.redeem(tokens.mintPairingCode({ kind: "console" }).code, "it-console", "console");
      const kbOps = tmp("act-ops-");
      const owner = { ...ev("ev-1"), actor: { kind: "owner" } };
      const deliver = async () => {
        const box = new Outbox(tmp("act-box-"));
        drop(kbOps, "ev-1", owner); // the same lane file again: a retry whose ack was lost
        feedActivity(kbOps, ["alpha"], box);
        await flushOutbox(box, httpOutboxSender({ hubUrl: hub.url, token: tok.token }), { now: () => Date.now() });
        expect(box.list()).toEqual([]);
      };
      const stored = () => {
        const dir = join(dataDir, "ledger");
        return readdirSync(dir)
          .filter((n) => /^activity-\d{4}-\d{2}\.jsonl$/.test(n))
          .flatMap((n) =>
            readFileSync(join(dir, n), "utf8")
              .split("\n")
              .filter(Boolean)
              .map((l) => (JSON.parse(l) as { id: string }).id),
          );
      };
      await deliver();
      await deliver();
      await hub.close();
      hub = await createHubServer({ dataDir, port: 0, authPollMs: 30, kbPollMs: 0, kbSettleMs: -1 });
      await deliver();
      expect(stored()).toEqual(["ev-1"]);
    } finally {
      await hub.close();
    }
  });
});
