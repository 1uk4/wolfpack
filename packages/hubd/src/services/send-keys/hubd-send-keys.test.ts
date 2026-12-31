import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, parseLinkFrame } from "@wolfpack/protocol";
import { createHubServer, type HubOptions, type HubServer } from "../../server.js";
import { FIXTURE_DOMAIN } from "../../testing/fixture.js";
import { bearer, wolfCast } from "../../testing/tokens.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const w of sockets.splice(0)) w.terminate();
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function eventually(cond: () => unknown, what: string): Promise<void> {
  const end = Date.now() + 5000;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(15);
  }
}

type Answer = "accepted" | "unavailable" | "refused" | "unsupported" | "silent";
type Sent = { wolf: string; requestId: string; text: string };

async function setup(opts: Partial<HubOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-send-"));
  tmp.push(dir);
  const start = async () => {
    const h = await createHubServer({ dataDir: dir, authPollMs: 30, curator: { enabled: false }, ...opts });
    servers.push(h);
    return h;
  };
  let hub = await start();
  const cast = await wolfCast(hub, ["alpha", "beta"], FIXTURE_DOMAIN);
  const req = async (who: Record<string, string>, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${hub.url}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...who },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const retire = async (wolf: string) => {
    const tag = (await fetch(`${hub.url}/v1/wolves/${wolf}`, { headers: cast.operator })).headers.get("etag")!;
    return (await req({ ...cast.operator, "If-Match": tag }, "POST", `/v1/wolves/${wolf}/retire`)).status;
  };
  const createKey = async (wolf = "alpha") => {
    const r = await req(cast.operator, "POST", "/v1/send-keys", { wolf, label: "phone" });
    expect(r.status).toBe(200);
    return r.body as { id: string; key: string };
  };
  const send = (key: string, id: string, text = "hello") => req(bearer(key), "POST", "/v1/send", { id, text });
  const list = async () => (await req(cast.operator, "GET", "/v1/send-keys")).body.items as any[];
  async function machine(wolf: string, o: { answer?: Answer; commands?: string[] } = {}) {
    const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: cast.wolves[wolf]!.Authorization! } });
    sockets.push(ws);
    const m = { ws, answer: o.answer ?? ("accepted" as Answer), got: [] as Sent[] };
    let welcomed = false;
    ws.on("message", (d) => {
      const p = parseLinkFrame(d.toString());
      if (!p.ok) return;
      if (p.frame.t === "welcome") welcomed = true;
      if (p.frame.t !== "cmd" || p.frame.kind !== "wolf.send") return;
      m.got.push(p.frame.args as Sent);
      if (m.answer !== "silent") ws.send(JSON.stringify({ t: "cmd.result", id: p.frame.id, ok: true, data: { outcome: m.answer } }));
    });
    await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
    ws.send(
      JSON.stringify({
        t: "hello",
        v: LINK_PROTOCOL_VERSION,
        hostId: `h-${wolf}`,
        laptop: false,
        wolves: [{ name: wolf, domains: [FIXTURE_DOMAIN] }],
        kbRevisions: {},
        commands: o.commands ?? ["wolf.send"],
      }),
    );
    await eventually(() => welcomed, "welcome");
    return m;
  }
  const restart = async () => {
    await servers.pop()!.close();
    hub = await start();
  };
  const stop = async () => void (await servers.pop()!.close());
  const close = () => hub.close();
  async function slowSend(key: string, id: string) {
    const body = JSON.stringify({ id, text: "slow" });
    const r = request(`${hub.url}/v1/send`, { method: "POST", headers: { ...bearer(key), "Content-Length": Buffer.byteLength(body) } });
    const answer = new Promise<{ status: number; body: any }>((resolve, reject) => {
      r.on("error", reject);
      r.on("response", (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode!, body: JSON.parse(text) }));
      });
    });
    r.write(body.slice(0, 5));
    await sleep(100);
    return { answer, finish: () => r.end(body.slice(5)) };
  }
  return {
    dir,
    cast,
    req,
    createKey,
    retire,
    send,
    list,
    machine,
    restart,
    stop,
    start: async () => void (hub = await start()),
    close,
    slowSend,
    url: () => hub.url,
  };
}

function disk(dir: string): string {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((f) => join(dir, f))
    .filter((f) => statSync(f).isFile())
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
}

const DONE = { accepted: true, waiting: false };
const NO = { accepted: false, waiting: false };

describe("sending with a send key", () => {
  it("puts the text in the key's wolf, under a retry id that differs between keys", async () => {
    const t = await setup();
    const [a, b] = [await t.createKey(), await t.createKey()];
    const alpha = await t.machine("alpha");
    const beta = await t.machine("beta");
    expect((await t.send(a.key, "x".repeat(128), "  as typed\n")).body).toEqual(DONE);
    await t.send(a.key, "x".repeat(128));
    await t.send(b.key, "x".repeat(128));
    expect(alpha.got[0]).toMatchObject({ wolf: "alpha", text: "  as typed\n" });
    const ids = alpha.got.map((g) => g.requestId);
    expect([ids[0] === ids[1], ids[0] === ids[2], ids[0]!.length <= 128]).toEqual([true, false, true]);
    expect(beta.got).toEqual([]);
  });

  it("answers not accepted, naming nothing, when the wolf refuses or its machine is too old", async () => {
    const t = await setup();
    const a = await t.createKey();
    const b = await t.createKey("beta");
    const alpha = await t.machine("alpha", { answer: "refused" });
    await t.machine("beta", { commands: [] });
    expect((await t.send(a.key, "1")).body).toEqual(NO);
    alpha.answer = "unsupported";
    expect((await t.send(a.key, "2")).body).toEqual(NO);
    expect((await t.send(b.key, "1")).body).toEqual(NO);
  });

  it("shows the key once, keeps only its hash, and records the last use", async () => {
    const t = await setup();
    const a = await t.createKey();
    expect(a.key).toMatch(/^wpsend_[A-Za-z0-9_-]{43}$/);
    expect((await t.list())[0]).toMatchObject({ id: a.id, wolf: "alpha", label: "phone", lastUsedAt: null, waiting: 0 });
    await t.machine("alpha");
    await t.send(a.key, "1");
    const [row] = await t.list();
    expect(row.lastUsedAt).toMatch(/^\d{4}-/);
    expect(JSON.stringify(row)).not.toContain(a.key);
    await t.restart();
    expect((await t.list())[0].lastUsedAt).toBe(row.lastUsedAt);
    expect(disk(t.dir)).not.toContain(a.key.slice("wpsend_".length));
  });

  it("refuses the next send after the key is switched off", async () => {
    const t = await setup();
    const a = await t.createKey();
    const alpha = await t.machine("alpha");
    expect((await t.req(t.cast.operator, "DELETE", `/v1/send-keys/${a.id}`)).status).toBe(200);
    expect((await t.send(a.key, "1")).status).toBe(401);
    expect(alpha.got).toEqual([]);
    expect(await t.list()).toEqual([]);
  });

  it("switches a wolf's keys off when the wolf is retired", async () => {
    const t = await setup();
    const a = await t.createKey();
    expect(await t.retire("alpha")).toBe(200);
    await eventually(async () => (await t.send(a.key, "1")).status === 401, "key switched off");
  });
});

describe("a key that stops working", () => {
  it("delivers nothing when the key is switched off while the body is arriving", async () => {
    const t = await setup();
    const a = await t.createKey();
    const alpha = await t.machine("alpha");
    const slow = await t.slowSend(a.key, "1");
    await t.req(t.cast.operator, "DELETE", `/v1/send-keys/${a.id}`);
    slow.finish();
    expect((await slow.answer).status).toBe(401);
    expect(alpha.got).toEqual([]);
  });

  it("switches a wolf's keys off when the wolf is removed from the pack", async () => {
    const t = await setup();
    const a = await t.createKey();
    const got = await fetch(`${t.url()}/v1/pack`, { headers: t.cast.operator });
    const { pack } = (await got.json()) as any;
    delete pack.wolves.alpha;
    const put = await t.req({ ...t.cast.operator, "If-Match": got.headers.get("etag")! }, "PUT", "/v1/pack", { pack });
    expect(put.status).toBe(200);
    await eventually(async () => (await t.send(a.key, "1")).status === 401, "key switched off");
  });

  it("answers an unknown and a switched-off key alike", async () => {
    const t = await setup();
    const a = await t.createKey();
    await t.req(t.cast.operator, "DELETE", `/v1/send-keys/${a.id}`);
    const seen = async (key: string) => {
      const r = await t.send(key, "1");
      const { requestId: _id, ...error } = r.body.error;
      return [r.status, { ...r.body, error }];
    };
    expect(await seen(a.key)).toEqual(await seen("wpsend_neverexisted"));
  });
});

describe("who may do what", () => {
  it("lets only an owner device manage keys, only for a known wolf, and no login send", async () => {
    const t = await setup();
    const a = await t.createKey();
    for (const who of [t.cast.wolves.alpha!, bearer(a.key), {}]) {
      const statuses = [
        (await t.req(who, "GET", "/v1/send-keys")).status,
        (await t.req(who, "POST", "/v1/send-keys", { wolf: "alpha", label: "x" })).status,
        (await t.req(who, "DELETE", `/v1/send-keys/${a.id}`)).status,
      ];
      expect(statuses).toEqual(who === t.cast.wolves.alpha ? [403, 403, 403] : [401, 401, 401]);
    }
    expect((await t.req(t.cast.operator, "POST", "/v1/send-keys", { wolf: "gamma", label: "x" })).status).toBe(404);
    expect((await t.req(t.cast.operator, "DELETE", "/v1/send-keys/sk-nope")).status).toBe(404);
    expect((await t.req(t.cast.operator, "POST", "/v1/send", { id: "1", text: "hi" })).status).toBe(401);
  });

  it("delivers wolf.send itself only: the owner can neither command a machine nor relay to the wolf's route", async () => {
    const t = await setup();
    const alpha = await t.machine("alpha");
    const args = { wolf: "alpha", requestId: "r1", text: "hi" };
    expect((await t.req(t.cast.operator, "POST", "/v1/machines/h-alpha/commands", { kind: "wolf.send", args })).status).toBe(400);
    expect((await t.req(t.cast.operator, "POST", "/v1/wolves/alpha/send", args)).status).toBe(403);
    expect(alpha.got).toEqual([]);
  });
});

describe("limits", () => {
  it("refuses a 101st key and says to switch one off, until one is", async () => {
    const t = await setup();
    const first = await t.createKey();
    for (let i = 1; i < 100; i++) await t.createKey();
    const add = () => t.req(t.cast.operator, "POST", "/v1/send-keys", { wolf: "alpha", label: "phone" });
    expect(await add()).toMatchObject({ status: 400, body: { error: { code: "invalid_request", message: expect.stringContaining("switch one off first") } } });
    expect((await t.req(t.cast.operator, "DELETE", `/v1/send-keys/${first.id}`)).status).toBe(200);
    expect((await add()).status).toBe(200);
  });

  it("takes 32,000 multi-byte characters and refuses a body over the size limit", async () => {
    const t = await setup();
    const a = await t.createKey();
    await t.machine("alpha");
    expect((await t.send(a.key, "1", "€".repeat(32_000))).body).toEqual(DONE);
    expect((await t.req(bearer(a.key), "POST", "/v1/send", `{"id":"2","text":"hi"}${" ".repeat(200_000)}`)).status).toBe(413);
    const bad = await t.req(bearer(a.key), "POST", "/v1/send", { id: "3", text: "hi", "secret words": 1 });
    expect([bad.status, JSON.stringify(bad.body).includes("secret words")]).toEqual([400, false]);
  });

  it("allows one key 30 sends a minute", async () => {
    let now = Date.parse("2026-01-02T00:00:00Z");
    const t = await setup({ now: () => now });
    const [a, b] = [await t.createKey(), await t.createKey()];
    await t.machine("alpha");
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await t.send(a.key, `${i}`)).status);
    expect([statuses.filter((s) => s === 200).length, statuses[30]]).toEqual([30, 429]);
    expect((await t.send(b.key, "1")).status).toBe(200);
    now += 60_000;
    expect((await t.send(a.key, "31")).status).toBe(200);
  });

  it("answers 429 after 10 failed attempts and still serves a valid key from the same address", async () => {
    const t = await setup();
    const a = await t.createKey();
    await t.machine("alpha");
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await t.send(`wpsend_wrong${i}`, "1")).status);
    expect(statuses).toEqual([...Array<number>(10).fill(401), 429]);
    expect((await t.send(a.key, "1")).body).toEqual(DONE);
  });
});

describe("logs", () => {
  it("never holds the key or the text", async () => {
    const lines: unknown[][] = [];
    for (const k of ["log", "error", "warn", "info", "debug"] as const) vi.spyOn(console, k).mockImplementation((...a) => void lines.push(a));
    const t = await setup({ commandTimeoutMs: 100 });
    const a = await t.createKey();
    const alpha = await t.machine("alpha");
    await t.send(a.key, "1", "private words");
    alpha.answer = "silent";
    await t.send(a.key, "2", "private words");
    await t.req(bearer(a.key), "POST", "/v1/send", `{"id":"3","text":"private words`);
    const out = lines.map((l) => l.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : String(x))).join(" ")).join("\n");
    expect(out).toContain("kind=wolf.send");
    expect(out).not.toContain("private words");
    expect(out).not.toContain(a.key);
  });
});

const HELD = { accepted: true, waiting: true };
const texts = (m: { got: Sent[] }) => m.got.map((g) => g.text);

describe("waiting messages", () => {
  it("keeps one copy while the machine is away and delivers it when it connects, also after a hub restart", async () => {
    const t = await setup();
    const a = await t.createKey();
    expect((await t.send(a.key, "1", "for later")).body).toEqual(HELD);
    expect((await t.send(a.key, "1", "for later")).body).toEqual(HELD);
    expect((await t.list())[0].waiting).toBe(1);
    await t.restart();
    const alpha = await t.machine("alpha");
    await eventually(async () => (await t.list())[0].waiting === 0, "delivered");
    expect(texts(alpha)).toEqual(["for later"]);
  });

  it("keeps a message it called waiting while the machine is too old to take it, also after a hub restart", async () => {
    const t = await setup();
    const a = await t.createKey();
    expect((await t.send(a.key, "1", "rollout")).body).toEqual(HELD);
    await t.restart();
    const oldWorkerd = await t.machine("alpha", { commands: [] });
    await sleep(100);
    expect((await t.list())[0].waiting).toBe(1);
    oldWorkerd.ws.terminate();
    const oldWolfd = await t.machine("alpha", { answer: "unsupported" });
    await eventually(() => oldWolfd.got.length === 1, "tried");
    await sleep(50);
    expect((await t.list())[0].waiting).toBe(1);
    oldWolfd.ws.terminate();
    const current = await t.machine("alpha");
    await eventually(async () => (await t.list())[0].waiting === 0, "delivered");
    expect(texts(current)).toEqual(["rollout"]);
  });

  it("answers waiting to a send whose body finishes while the hub stops", async () => {
    const t = await setup();
    const a = await t.createKey();
    const slow = await t.slowSend(a.key, "1");
    const closing = t.close();
    slow.finish();
    expect((await slow.answer).body).toEqual(HELD);
    await closing;
  }, 4000);

  it("retries after a timeout under the same id, and new messages queue behind in order", async () => {
    const t = await setup({ commandTimeoutMs: 100, sendRetryMs: 60 });
    const a = await t.createKey();
    const alpha = await t.machine("alpha", { answer: "silent" });
    expect((await t.send(a.key, "1", "first")).body).toEqual(HELD);
    expect((await t.send(a.key, "2", "second")).body).toEqual(HELD);
    expect(texts(alpha)).not.toContain("second");
    alpha.answer = "accepted";
    await eventually(async () => (await t.list())[0].waiting === 0, "delivered");
    const last = alpha.got.slice(-2);
    expect(last.map((g) => g.text)).toEqual(["first", "second"]);
    expect(last[0]!.requestId).toBe(alpha.got[0]!.requestId);
  });

  it("retries when the connected machine reports, as after a wolf restart", async () => {
    let now = Date.parse("2026-01-02T00:00:00Z");
    const t = await setup({ now: () => now });
    const a = await t.createKey();
    const alpha = await t.machine("alpha", { answer: "unavailable" });
    expect((await t.send(a.key, "1")).body).toEqual(HELD);
    alpha.answer = "accepted";
    now += 30_000;
    alpha.ws.send(JSON.stringify({ t: "report", entries: [] }));
    await eventually(async () => (await t.list())[0].waiting === 0, "delivered");
    expect(alpha.got).toHaveLength(2);
  });

  it("delivers two copies sent at once only once, and answers both", async () => {
    const t = await setup();
    const a = await t.createKey();
    const alpha = await t.machine("alpha");
    const both = await Promise.all([t.send(a.key, "1"), t.send(a.key, "1")]);
    expect(both.map((r) => r.body.accepted)).toEqual([true, true]);
    expect(new Set(alpha.got.map((g) => g.requestId)).size).toBe(1);
  });

  it("drops a message 24 hours after it arrived, also when the hub was off", async () => {
    let now = Date.parse("2026-01-02T00:00:00Z");
    const t = await setup({ now: () => now });
    const a = await t.createKey();
    await t.send(a.key, "1", "stale words");
    now += 24 * 3_600_000 - 1;
    expect((await t.list())[0].waiting).toBe(1);
    now += 1;
    await t.restart();
    expect(disk(t.dir)).not.toContain("stale words");
    const alpha = await t.machine("alpha");
    await sleep(100);
    expect([alpha.got, (await t.list())[0].waiting]).toEqual([[], 0]);
  });

  it("holds at most 20 messages for a key", async () => {
    const t = await setup();
    const a = await t.createKey();
    for (let i = 0; i < 20; i++) expect((await t.send(a.key, `${i}`)).body).toEqual(HELD);
    expect((await t.send(a.key, "20")).body).toEqual(NO);
    expect((await t.send(a.key, "0")).body).toEqual(HELD);
  });

  it("deletes a key's waiting messages when it is switched off, during a delivery too", async () => {
    const t = await setup({ sendRetryMs: 60, commandTimeoutMs: 400 });
    const [a, b] = [await t.createKey(), await t.createKey()];
    const alpha = await t.machine("alpha", { answer: "silent" });
    const inFlight = t.send(a.key, "1", "handed over");
    await eventually(() => alpha.got.length === 1, "handed to the machine");
    const queued = t.send(a.key, "2", "still queued");
    await eventually(async () => (await t.list())[0].waiting === 2, "queued");
    await t.req(t.cast.operator, "DELETE", `/v1/send-keys/${a.id}`);
    expect([(await inFlight).body, (await queued).body]).toEqual([NO, NO]);
    expect(disk(t.dir)).not.toContain("still queued");
    alpha.answer = "accepted";
    await t.send(b.key, "1", "other key");
    await eventually(() => texts(alpha).includes("other key"), "the queue moves on");
    expect(texts(alpha)).not.toContain("still queued");
  });
});

describe("damaged files", () => {
  const spyLog = () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...a) => void lines.push(a.map(String).join(" ")));
    return lines;
  };
  async function stopped() {
    const t = await setup();
    const a = await t.createKey();
    await t.send(a.key, "1", "waiting words");
    await t.stop();
    return { t, a, root: join(t.dir, "send-keys") };
  }

  it.each([
    ["keys.json that is not JSON", "keys.json", "secretjunk{"],
    ["keys.json without a list", "keys.json", "{}"],
    ["keys.json holding null", "keys.json", "null"],
    ["keys.json with a broken row", "keys.json", `{"keys":[null]}`],
    ["an outbox that cannot be listed", "outbox", "secretjunk"],
  ])("starts with send keys unavailable and changes nothing: %s", async (_name, file, content) => {
    const { t, a, root } = await stopped();
    const path = join(root, file);
    rmSync(path, { recursive: true });
    writeFileSync(path, content);
    const before = disk(root);
    const lines = spyLog();
    await t.start();
    const alpha = await t.machine("alpha");
    const answers = [
      await t.send(a.key, "2"),
      await t.req(t.cast.operator, "GET", "/v1/send-keys"),
      await t.req(t.cast.operator, "POST", "/v1/send-keys", { wolf: "alpha", label: "x" }),
      await t.req(t.cast.operator, "DELETE", `/v1/send-keys/${a.id}`),
    ];
    expect(answers.map((r) => [r.status, r.body.error.message])).toEqual(Array(4).fill([502, "send keys are unavailable on this hub; see its log"]));
    await sleep(50);
    expect(alpha.got).toEqual([]);
    expect(disk(root)).toBe(before);
    expect(lines.filter((l) => l.includes(path))).toHaveLength(1);
    expect(lines.join("\n")).not.toContain("secretjunk");
  });

  it.each(["secretjunk{", "null", "{}"])("skips a damaged outbox file holding %s and delivers the others", async (content) => {
    const { t, root } = await stopped();
    const bad = join(root, "outbox", "bad.json");
    writeFileSync(bad, content);
    const lines = spyLog();
    await t.start();
    const alpha = await t.machine("alpha");
    await eventually(async () => (await t.list())[0].waiting === 0, "delivered");
    expect(texts(alpha)).toEqual(["waiting words"]);
    expect(readFileSync(bad, "utf8")).toBe(content);
    expect(lines.filter((l) => l.includes(bad))).toHaveLength(1);
    expect(lines.join("\n")).not.toContain("secretjunk");
  });

  it.each(["junk{", "null", `{"x":1}`])("lists the keys with a last-used file holding %s", async (content) => {
    const t = await setup();
    const a = await t.createKey();
    await t.stop();
    mkdirSync(join(t.dir, "send-keys"), { recursive: true });
    writeFileSync(join(t.dir, "send-keys", "last-used.json"), content);
    await t.start();
    expect(await t.list()).toMatchObject([{ id: a.id, lastUsedAt: null }]);
  });
});
