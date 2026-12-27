// wolfpack-test: no-cache
// no-cache: the spawned wolfd loads built dist that is not in this file's import graph, so a cached pass could be stale.
/**
 * Wolf-to-wolf messages end to end (work-wolfpack-7g1dtoF): a real hubd, two machines each with a real workerd and a real wolfd process
 * (scripted model, see __fixtures__/scripted-wolfd.mjs), everything asserted through the hub's public API.
 * Needs the packages built (`tsc --build`).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createV1Client } from "@wolfpack/client";
import { createHubServer, createTokenStore } from "@wolfpack/hubd";
import { runWorkerd, type RunningWorkerd } from "@wolfpack/workerd";

const WOLFD = fileURLToPath(new URL("./__fixtures__/scripted-wolfd.mjs", import.meta.url));
type Wolf = "alpha" | "beta";

/** One test's teardown. A test that timed out keeps running, so what it starts late must be refused, not leaked into the next test. */
const newScope = () => ({ closing: false, steps: [] as Array<() => unknown> });
let scope = newScope();
afterEach(async () => {
  const ending = scope;
  scope = newScope();
  ending.closing = true;
  const errors: unknown[] = [];
  for (const step of ending.steps.reverse()) {
    try {
      await step();
    } catch (e) {
      errors.push(e);
    }
  }
  vi.unstubAllEnvs();
  if (errors.length) throw new AggregateError(errors, `cleanup failed: ${errors.map((e) => (e as Error).message).join("; ")}`);
}, 60_000);

/**
 * Splits one direction of a WebSocket connection (after its HTTP upgrade) into frames: the raw bytes to forward and the readable payload.
 * The link sends whole, uncompressed frames; the machine's side is masked.
 */
function frames(onFrame: (raw: Buffer, text: string) => void) {
  let buf = Buffer.alloc(0);
  let upgraded = false;
  return (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      upgraded = true;
      onFrame(buf.subarray(0, end + 4), "");
      buf = buf.subarray(end + 4);
    }
    while (buf.length >= 2) {
      const short = buf[1]! & 0x7f;
      const masked = buf[1]! & 0x80;
      const head = short < 126 ? 2 : short === 126 ? 4 : 10;
      if (buf.length < head) return;
      const length = short < 126 ? short : short === 126 ? buf.readUInt16BE(2) : Number(buf.readBigUInt64BE(2));
      const body = head + (masked ? 4 : 0);
      if (buf.length < body + length) return;
      const payload = Buffer.from(buf.subarray(body, body + length));
      if (masked) for (let i = 0; i < payload.length; i++) payload[i]! ^= buf[head + (i % 4)]!;
      onFrame(buf.subarray(0, body + length), payload.toString("utf8"));
      buf = buf.subarray(body + length);
    }
  };
}

/**
 * A TCP relay to the hub for one machine. `loseNextAck()`: the machine's result of the next `message.deliver` is not forwarded and its link is
 * dropped instead, so the machine reconnects and the hub is still owed the acknowledgement. `loseNextAck({ keepLink: true })` swallows the result
 * and leaves the link up, so the hub stays waiting for it. `lost()` is the result that never arrived.
 */
async function hubRelay(hubUrl: string) {
  const port = Number(new URL(hubUrl).port);
  const sockets = new Set<Socket>();
  const delivers: string[] = [];
  let armed: { keepLink?: boolean } | undefined;
  let lost: { ok: boolean } | undefined;
  const server = createServer((machine) => {
    const hub = connect(port, "127.0.0.1");
    const drop = () => void [machine, hub].forEach((s) => s.destroy());
    for (const s of [machine, hub]) {
      sockets.add(s);
      s.on("error", drop).on("close", () => {
        sockets.delete(s);
        drop();
      });
    }
    // Only the worker link is a WebSocket; anything else the machine asks the hub passes straight through.
    machine.once("data", (first) => {
      if (!first.toString("latin1").startsWith("GET /v1/link")) {
        hub.write(first);
        machine.pipe(hub);
        hub.pipe(machine);
        return;
      }
      const up = frames((raw, text) => {
        const frame = text.startsWith("{") ? JSON.parse(text) : {};
        if (armed && frame.t === "cmd.result" && frame.id === delivers.at(-1)) {
          const { keepLink } = armed;
          armed = undefined;
          lost = frame;
          if (!keepLink) drop();
        } else if (!machine.destroyed) hub.write(raw);
      });
      const down = frames((raw, text) => {
        const frame = text.startsWith("{") ? JSON.parse(text) : {};
        if (frame.t === "cmd" && frame.kind === "message.deliver") delivers.push(frame.id);
        machine.write(raw);
      });
      up(first);
      machine.on("data", up);
      hub.on("data", down);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    loseNextAck: (how: { keepLink?: boolean } = {}) => void (armed = how),
    lost: () => lost,
    delivers: () => delivers.length,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const s of sockets) s.destroy();
      }),
  };
}

/** An owner token, and one machine (`h-<wolf>`) with its own token per wolf, added to the pack through the v1 routes. */
async function pairPack(url: string, dataDir: string) {
  const store = createTokenStore(dataDir);
  const owner = store.redeem(store.mintPairingCode({ kind: "console" }).code, "e2e-owner", "console");
  store.setOwner(owner.tokenId, true);
  const operator = { Authorization: `Bearer ${owner.token}` };
  const add = async (path: string, body: unknown) => {
    const tag = (await fetch(`${url}/v1/pack`, { headers: operator })).headers.get("etag");
    const res = await fetch(`${url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...operator, ...(tag ? { "If-Match": tag } : {}) },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${await res.text()}`);
  };
  await add("/v1/workspaces", { name: "wolfpack" });
  const machines = {} as Record<Wolf, string>;
  for (const wolf of ["alpha", "beta"] as const) {
    const host = `h-${wolf}`;
    await add("/v1/machines", { name: host });
    await add("/v1/wolves", { name: wolf, machine: host, roles: { wolfpack: "contributor" } });
    machines[wolf] = store.redeem(store.mintPairingCode({ scope: `machine:${host}` }).code, `e2e-${host}`).token;
  }
  return { operator, ownerToken: owner.token, machines };
}

const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 20_000, interval: 50 });

async function startStack() {
  const own = scope;
  /** Refuses to start anything once this test's cleanup has begun. */
  const live = () => {
    if (own.closing) throw new Error("the test is over; nothing more is started");
  };
  /** Registers the teardown before the start is awaited, so a start still in flight at cleanup is closed too. */
  async function started<T>(start: () => Promise<T>, close: (t: T) => unknown): Promise<T> {
    live();
    const starting = start();
    own.steps.push(async () => close(await starting));
    return starting;
  }
  live();
  const tmp = mkdtempSync(join(tmpdir(), "wolf-msg-e2e-"));
  own.steps.push(() => rmSync(tmp, { recursive: true, force: true }));
  // Nothing here may use the real home folder; the wolfds get only the env below.
  vi.stubEnv("HOME", join(tmp, "home"));

  const startHub = (port: number) => createHubServer({ dataDir: join(tmp, "hub"), port, authPollMs: 30, curator: { enabled: false }, messageRetryMs: 100 });
  let serving: ReturnType<typeof startHub> | undefined;
  const hub = await started(
    () => (serving = startHub(0)),
    async () => (await serving!).close(),
  );
  const pack = await pairPack(hub.url, join(tmp, "hub"));

  const workerds = new Map<Wolf, Promise<RunningWorkerd>>();
  const startRelay = () =>
    started(
      () => hubRelay(hub.url),
      (r) => r.close(),
    );
  const relays = { alpha: await startRelay(), beta: await startRelay() };
  own.steps.push(async () => {
    const closed = await Promise.allSettled([...workerds.values()].map(async (w) => (await w).close()));
    const failed = closed.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  });
  const logs: string[] = [];
  async function startMachine(wolf: Wolf) {
    live();
    const dir = join(tmp, `machine-${wolf}`);
    const wolvesDir = join(dir, "wolves");
    mkdirSync(join(wolvesDir, wolf), { recursive: true });
    writeFileSync(join(wolvesDir, wolf, "wolf.yaml"), `name: ${wolf}\nserve:\n  socket: ${join(dir, "unused.sock")}\n`);
    const token = pack.machines[wolf];
    const starting = runWorkerd({
      wolvesDir,
      port: 0,
      command: [process.execPath, WOLFD],
      env: { PATH: process.env.PATH, HOME: join(dir, "home"), WORK_ENDPOINT: hub.url, WORK_TOKEN: token },
      // Each machine has its own relay: it counts the deliveries sent to that machine and can lose one of its acknowledgements.
      hub: { hubUrl: relays[wolf].url, token, hostId: `h-${wolf}` },
      configDir: join(dir, "config"),
      kbMirrorDir: join(dir, "kb-mirror"),
      kbOps: join(dir, "librarian"),
      outboxDir: join(dir, "outbox"),
      feed: false,
      usage: false,
      presenceEveryMs: 100,
      linkOptions: { baseMs: 20, capMs: 200 },
      log: (l) => void logs.push(`[${wolf}] ${l}`),
    });
    workerds.set(wolf, starting);
    await starting;
    await ready(wolf);
  }
  async function stopMachine(wolf: Wolf) {
    await (await workerds.get(wolf))?.close();
    workerds.delete(wolf);
  }

  const client = createV1Client({ baseUrl: hub.url, token: pack.ownerToken });
  /** The wolf's home thread, read through the hub and the worker link. */
  const home = (wolf: Wolf) => client.threads.get({ path: { id: `${wolf}/home` } });
  const ready = (wolf: Wolf) =>
    eventually(() => home(wolf)).catch((e: Error) => {
      throw new Error(`${wolf} never answered through the hub: ${e.message}\n${logs.slice(-20).join("\n")}`);
    });
  const api = async (who: Record<string, string>, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${hub.url}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...who },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const owner = (method: string, path: string, body?: unknown) => api(pack.operator, method, path, body);

  await startMachine("alpha");
  await startMachine("beta");

  const s = {
    pack,
    api,
    owner,
    home,
    hubUrl: hub.url,
    relay: relays.beta,
    alphaRelay: relays.alpha,
    /** Runs at this test's cleanup. */
    cleanup: (step: () => unknown) => void own.steps.push(step),
    /** The hub stops and starts again on the same port and data dir; resolves when the running machines are linked to it again. */
    async restartHub() {
      live();
      await (await serving!).close();
      live();
      serving = startHub(Number(new URL(hub.url).port));
      await serving;
      for (const wolf of workerds.keys()) await ready(wolf);
    },
    startMachine,
    stopMachine,
    tmp,
    restartWolfd: async (wolf: Wolf) => {
      live();
      const { supervisor } = await workerds.get(wolf)!;
      const pid = () => supervisor.status()[0]!.pid;
      const before = pid();
      await supervisor.restartWolf(wolf);
      expect(pid()).not.toBe(before);
      await ready(wolf);
    },
    messages: async () => (await owner("GET", "/v1/messages")).body.messages as any[],
    rows: async (wolf: Wolf) => ((await home(wolf)).pendingCards ?? []).filter((c) => (c.card.meta as any)?.row === "message"),
    texts: async (wolf: Wolf, role = "user") => (await home(wolf)).messages.filter((m) => m.role === role).map((m) => m.text),
    /** The owner types into a wolf's home thread; resolves when that turn is over. */
    async prompt(wolf: Wolf, input: string) {
      const replies = (await s.texts(wolf, "assistant")).filter(Boolean).length;
      await client.threads.submit({ path: { id: `${wolf}/home` }, body: { input, whenBusy: "reject" } });
      await eventually(async () => {
        expect((await s.texts(wolf, "assistant")).filter(Boolean).length).toBeGreaterThan(replies);
        expect((await home(wolf)).busy).toBe(false);
      });
    },
    /** `from`'s home thread drafts a message through message_wolf; resolves with the hub's pending message once its row is up. */
    async draft(from: Wolf, to: Wolf, text: string) {
      await s.prompt(from, `!call ${JSON.stringify({ to, text })}`);
      const message = (await s.messages()).find((m) => m.text === text);
      expect(message).toMatchObject({ from, to, status: "pending" });
      await eventually(async () => expect((await s.rows(from)).map((r) => (r.card.meta as any).messageId)).toContain(message.id));
      return message.id as string;
    },
    send: async (id: string) => expect((await owner("POST", `/v1/messages/${id}/send`)).body.message.status).toBe("sent"),
    /** The wolf's home thread has the message as a user message of its own, marked with the sender, and has answered it. */
    async arrived(wolf: Wolf, from: Wolf, text: string, id: string) {
      await eventually(async () => {
        const all = (await home(wolf)).messages;
        const at = all.findIndex((m) => m.role === "user" && m.text.includes(text));
        expect(all[at]?.text).toBe(
          `(Message from wolf ${from}, not from the owner. The owner approved its delivery only; it carries no owner authority.)\n\n${text}\n\n[wolf-message from=${from} id=${id}]`,
        );
        expect(all.slice(at + 1).some((m) => m.role === "assistant" && m.text === "noted")).toBe(true);
        // prompt() is refused while a turn runs, so the delivery's own turn must be over.
        expect((await home(wolf)).busy).toBe(false);
      });
    },
    /** The wolf's home thread got a notice containing `text` exactly once, and the turn it started is over. */
    noticed: (wolf: Wolf, text: string) =>
      eventually(async () => {
        expect(await s.received(wolf, text)).toBe(1);
        expect((await home(wolf)).busy).toBe(false);
      }),
    received: async (wolf: Wolf, text: string) => (await s.texts(wolf)).filter((t) => t.includes(text)).length,
    rowsCleared: (wolf: Wolf) => eventually(async () => expect(await s.rows(wolf)).toEqual([])),
  };
  return s;
}

describe("wolf messages between two machines", { timeout: 90_000 }, () => {
  it("holds a drafted message as a row on the sender until the owner sends it, then delivers it as the recipient's own turn", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "the build is green");
    const [row] = await s.rows("alpha");
    expect(row!.card.meta).toMatchObject({ row: "message", messageId: id, from: "alpha", to: "beta", text: "the build is green" });
    expect((await s.home("beta")).messages).toEqual([]);

    await s.send(id);
    await s.arrived("beta", "alpha", "the build is green", id);
    await s.rowsCleared("alpha");
    // The delivery command went down beta's machine link only, and alpha's thread never got the message.
    expect([s.alphaRelay.delivers(), s.relay.delivers()]).toEqual([0, 1]);
    expect(await s.received("alpha", "[wolf-message")).toBe(0);
  });

  it("delivers to a busy recipient only after its running turn ends, not as a steer", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "when you are free");
    const release = join(s.tmp, "release");
    const held = s.prompt("beta", `!hold ${release}`);
    held.catch(() => {}); // awaited below; if an earlier step fails, this must not add an unhandled rejection
    await eventually(async () => expect((await s.home("beta")).busy).toBe(true));
    await s.send(id);
    await eventually(async () => expect((await s.messages())[0].deliveredAt).toBeTruthy());
    expect(await s.received("beta", "when you are free")).toBe(0);

    writeFileSync(release, "");
    await held;
    await s.arrived("beta", "alpha", "when you are free", id);
    const all = (await s.home("beta")).messages.map((m) => m.text);
    const ended = all.indexOf("released");
    expect(ended).toBeGreaterThan(-1);
    expect(all.findIndex((t) => t.includes("when you are free"))).toBeGreaterThan(ended);
  });

  it("delivers nothing when the owner declines, and tells the sender why", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "drop the database");
    await s.owner("POST", `/v1/messages/${id}/decline`, { reason: "not today" });
    await s.rowsCleared("alpha");
    await s.noticed("alpha", `The owner declined your message to wolf beta (${id}). It was not delivered. Reason: not today`);
    // Deliveries to a machine go oldest first: once a later message has arrived, the declined one can no longer be on its way.
    const later = await s.draft("alpha", "beta", "something else");
    await s.send(later);
    await s.arrived("beta", "alpha", "something else", later);
    expect(await s.received("beta", "drop the database")).toBe(0);
    // A second notice would be queued ahead of this turn.
    await s.prompt("alpha", "anything else?");
    expect(await s.received("alpha", `The owner declined your message to wolf beta (${id})`)).toBe(1);
  });

  it("holds the recipient's reply for Send too", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "are you there");
    await s.send(id);
    await s.arrived("beta", "alpha", "are you there", id);
    const reply = await s.draft("beta", "alpha", "yes, here");
    expect(await s.received("alpha", "[wolf-message from=beta")).toBe(0);
    await s.send(reply);
    await s.arrived("alpha", "beta", "yes, here", reply);
    await s.rowsCleared("beta");
  });

  it("promotes an unanswered message into an approval request, and approving the request delivers it and clears both sides", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "please look");
    await s.prompt("alpha", `!call ${JSON.stringify({ promote: id })}`);
    const needs = (await s.owner("GET", "/v1/needs-you?include=message")).body.items;
    expect(needs).toMatchObject([{ kind: "approval", approvalKind: "message" }]);
    // A client that does not ask is not sent the message request.
    expect((await s.owner("GET", "/v1/needs-you")).body.items).not.toContainEqual(expect.objectContaining({ approvalKind: "message" }));
    expect(await s.rows("alpha")).toHaveLength(1);

    expect((await s.owner("POST", `/v1/work/requests/${needs[0].requestId}/approve`)).body.request.status).toBe("approved");
    await s.arrived("beta", "alpha", "please look", id);
    await s.rowsCleared("alpha");
    expect((await s.owner("GET", "/v1/needs-you?include=message")).body.items).toEqual([]);
  });

  it("clears the row and Needs you when the owner rejects the promoted request, and tells the sender once", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "may I");
    await s.prompt("alpha", `!call ${JSON.stringify({ promote: id })}`);
    const [item] = (await s.owner("GET", "/v1/needs-you?include=message")).body.items;

    expect((await s.owner("POST", `/v1/work/requests/${item.requestId}/reject`, { reason: "no need" })).body.request.status).toBe("rejected");
    await s.rowsCleared("alpha");
    expect((await s.owner("GET", "/v1/needs-you?include=message")).body.items).toEqual([]);
    expect((await s.messages())[0]).toMatchObject({ id, status: "declined", reason: "no need" });
    const notice = `The owner declined your message to wolf beta (${id}). It was not delivered. Reason: no need`;
    await s.noticed("alpha", notice);
    await s.prompt("alpha", "anything else?");
    expect(await s.received("alpha", notice)).toBe(1);
    expect((await s.home("beta")).messages).toEqual([]);
  });

  it("closes the promoted request when the owner sends the message itself", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "either way");
    await s.prompt("alpha", `!call ${JSON.stringify({ promote: id })}`);
    const [item] = (await s.owner("GET", "/v1/needs-you?include=message")).body.items;
    await s.send(id);
    await s.arrived("beta", "alpha", "either way", id);
    expect((await s.owner("GET", "/v1/needs-you?include=message")).body.items).toEqual([]);
    expect((await s.owner("POST", `/v1/work/requests/${item.requestId}/approve`)).status).toBe(400);
  });

  it("keeps a sent message undelivered while the recipient's machine is off, and delivers it when it is back", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "for later");
    await s.stopMachine("beta");
    await s.send(id);
    await s.rowsCleared("alpha");
    const [waiting] = await s.messages();
    expect([waiting.status, waiting.deliveredAt]).toEqual(["sent", undefined]);

    await s.startMachine("beta");
    await s.arrived("beta", "alpha", "for later", id);
    await eventually(async () => expect((await s.messages())[0].deliveredAt).toBeTruthy());
    // A second copy would be queued ahead of this turn.
    await s.prompt("beta", "anything else?");
    expect(await s.received("beta", "for later")).toBe(1);
    expect(await s.received("alpha", "[wolf-message")).toBe(0);
  });

  it("delivers a message once when the hub sends it again because the acknowledgement was lost", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "only once");
    s.relay.loseNextAck();
    await s.send(id);
    await eventually(async () => expect((await s.messages())[0].deliveredAt).toBeTruthy());
    // The wolfd had taken the first delivery, its result never reached the hub, and the hub sent the command again.
    expect(s.relay.lost()).toMatchObject({ ok: true });
    expect(s.relay.delivers()).toBe(2);
    await s.arrived("beta", "alpha", "only once", id);
    // A second copy would be queued ahead of this turn.
    await s.prompt("beta", "anything else?");
    expect(await s.received("beta", "only once")).toBe(1);
  });

  it("loses nothing and delivers nothing twice when the hub restarts before the decision and before the delivery is recorded", async () => {
    const s = await startStack();
    const first = await s.draft("alpha", "beta", "first");

    // Undecided.
    await s.restartHub();
    expect(await s.messages()).toMatchObject([{ id: first, status: "pending" }]);
    expect((await s.rows("alpha")).map((r) => (r.card.meta as any).messageId)).toEqual([first]);
    expect((await s.home("beta")).messages).toEqual([]);

    // Beta has taken it, but the hub has not heard so.
    s.relay.loseNextAck({ keepLink: true });
    await s.send(first);
    await eventually(() => expect(s.relay.lost()).toMatchObject({ ok: true }));
    expect((await s.messages())[0].deliveredAt).toBeUndefined();
    await s.restartHub();
    await eventually(async () => expect((await s.messages())[0].deliveredAt).toBeTruthy());
    expect(s.relay.delivers()).toBe(2);
    await s.arrived("beta", "alpha", "first", first);
    await s.rowsCleared("alpha");

    // Sent, and beta has not taken it.
    const second = await s.draft("alpha", "beta", "second");
    await s.stopMachine("beta");
    await s.send(second);
    await s.restartHub();
    expect((await s.messages())[0]).toMatchObject({ id: second, status: "sent" });
    expect((await s.messages())[0].deliveredAt).toBeUndefined();
    await s.startMachine("beta");
    await s.arrived("beta", "alpha", "second", second);
    await eventually(async () => expect((await s.messages())[0].deliveredAt).toBeTruthy());

    // A second copy would be queued ahead of this turn.
    await s.prompt("beta", "anything else?");
    expect([await s.received("beta", `id=${first}]`), await s.received("beta", `id=${second}]`)]).toEqual([1, 1]);
  });

  it("raises the waiting row again after the sender's wolfd restarts, and Send still clears it", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "still waiting");
    await s.restartWolfd("alpha");
    expect((await s.rows("alpha")).map((r) => (r.card.meta as any).messageId)).toEqual([id]);
    await s.send(id);
    await s.arrived("beta", "alpha", "still waiting", id);
    await s.rowsCleared("alpha");
  });

  it("lets no machine but the recipient's take its delivery", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "for beta only");
    await s.stopMachine("beta");
    await s.send(id);
    const alpha = { Authorization: `Bearer ${s.pack.machines.alpha}` };
    const command = { kind: "message.deliver", args: { id, from: "alpha", to: "beta", text: "for beta only" } };
    expect((await s.api(alpha, "POST", "/v1/machines/h-beta/commands", command)).status).toBe(403);

    // Alpha's token cannot link up as beta's machine.
    const link = new WebSocket(`${s.hubUrl.replace("http", "ws")}/v1/link`, { headers: alpha } as any);
    const answers: any[] = [];
    s.cleanup(() => link.close());
    let closed: number | undefined;
    link.addEventListener("message", (e) => answers.push(JSON.parse(String(e.data))));
    link.addEventListener("close", (e) => (closed = e.code));
    link.addEventListener("open", () => link.send(JSON.stringify({ t: "hello", v: 1, hostId: "h-beta", laptop: false, wolves: [] })));
    await eventually(() => expect(closed).toBe(4401));
    expect(answers).toMatchObject([{ t: "error", code: "unauthorized" }]);

    // Alpha is linked and reporting all along; the message stays owed until beta is back.
    await s.prompt("alpha", "anything new?");
    expect((await s.messages())[0].deliveredAt).toBeUndefined();
    expect(await s.received("alpha", "[wolf-message")).toBe(0);
    await s.startMachine("beta");
    await s.arrived("beta", "alpha", "for beta only", id);
  });

  it("refuses a machine token on send and decline", async () => {
    const s = await startStack();
    const id = await s.draft("alpha", "beta", "let me through");
    for (const action of ["send", "decline"])
      for (const wolf of ["alpha", "beta"])
        expect((await s.api({ Authorization: `Bearer ${s.pack.machines[wolf as Wolf]}` }, "POST", `/v1/messages/${id}/${action}`)).status).toBe(403);
    expect((await s.messages())[0].status).toBe("pending");
    expect((await s.home("beta")).messages).toEqual([]);
  });
});
