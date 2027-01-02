import type { HelperCatalogueBody } from "@wolfpack/protocol/helper-link";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { helperTokenSealContext, seal } from "@wolfpack/client/runtime";
import { createHash, generateKeyPairSync } from "node:crypto";
import { createLink, enrol, type LinkedService, readLink, takeEnrolment } from "./link.js";
import { initState } from "./state.js";

const status = { version: 0, waiting: [], localDisconnects: [], services: [] };
const catalogueOf = (service: string): HelperCatalogueBody => ({ user: "alpha", service, capturedAt: "2026-01-01T00:00:00.000Z", tools: [] });
const connection = (service: string, stamp = "s1") => ({ user: "alpha", service, stamp });

let requests: string[];
let logged: string[];
let answers: Record<string, (init?: RequestInit) => Promise<Response>>;
let connections: ReturnType<typeof connection>[];
let read: string[];

beforeEach(() => {
  requests = [];
  logged = [];
  answers = {};
  connections = [];
  read = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    const request = `${init?.method} ${url.split("/").at(-1)}`;
    requests.push(request);
    const fallback = request === "GET changes" ? { changes: [], declined: [] } : {};
    return answers[request]?.(init) ?? Promise.resolve(Response.json(fallback));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const linked = (over: Partial<LinkedService> = {}, mark?: Parameters<typeof createLink>[0]["mark"]) =>
  createLink({
    ...(mark ? { mark } : {}),
    link: { url: "https://hub.example.test", token: "t".repeat(40) },
    log: (line) => void logged.push(line),
    service: {
      deliver: async () => undefined,
      outbox: async () => [],
      taken: async () => {},
      report: () => status,
      connections: () => connections,
      catalogue: async (_user, service) => {
        read.push(service);
        return catalogueOf(service);
      },
      ...over,
    },
  });
const published = async (count: number) => {
  await vi.waitFor(() => expect(requests.filter((r) => r === "PUT catalogue")).toHaveLength(count));
  await new Promise((resolve) => setImmediate(resolve));
};

describe("the link's tool lists", () => {
  it("a round ends while a tool list is still being read, and so does the next", async () => {
    connections = [connection("a")];
    const link = linked({ catalogue: () => new Promise(() => {}) });
    expect([await link.round(), await link.round()]).toEqual(["ok", "ok"]);
    link.stop();
  }, 2000);

  it("publishes a changed connection first, then the one that has waited longest", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const link = linked();
    for (const [at, list] of [
      [1000, ["b"]],
      [2000, ["a", "b"]],
      [3000, ["a", "b", "c"]],
    ] as const) {
      vi.setSystemTime(at);
      connections = list.map((s) => connection(s));
      await link.round();
      await published(list.length);
    }
    read.length = 0;
    vi.setSystemTime(2 * 60 * 60_000);
    connections = [connection("a"), connection("b"), connection("c", "s2")];
    await link.round();
    await published(6);
    expect(read).toEqual(["c", "b", "a"]);
  });

  it("reads a connection that changed during a pass next, not after the others", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const names = ["b", "c", "d"];
    const link = linked({
      catalogue: async (_user, service) => {
        read.push(service);
        if (read.length === 4) connections = names.map((s) => connection(s, s === "d" ? "s2" : "s1"));
        return catalogueOf(service);
      },
    });
    connections = names.map((s) => connection(s));
    await link.round();
    await published(3);
    vi.setSystemTime(Date.now() + 2 * 60 * 60_000);
    await link.round();
    await published(6);
    expect(read.slice(3)).toEqual(["b", "d", "c"]);
  });

  it("goes on to the next list when one cannot be read, and the round still succeeds", async () => {
    connections = [connection("a"), connection("b")];
    const link = linked({
      catalogue: async (_user, service) => {
        if (service === "a") throw new Error("broken");
        return catalogueOf(service);
      },
    });
    expect(await link.round()).toBe("ok");
    await published(1);
  });

  it("tells the hub why a list could not be read", async () => {
    let sent: unknown;
    answers["PUT catalogue"] = async (init) => Response.json(((sent = JSON.parse(init!.body as string)), {}));
    connections = [connection("a")];
    const link = linked({ catalogue: async () => ({ failed: "too_large" }) });
    await link.round();
    await published(1);
    link.stop();
    expect(sent).toEqual({ user: "alpha", service: "a", failed: "too_large" });
  });

  it("gives way to other work between lists that are refused at once", async () => {
    connections = Array.from({ length: 50 }, (_, i) => connection(`s${i}`));
    const link = linked({
      catalogue: async (_user, service) => {
        read.push(service);
        return { failed: "busy" };
      },
    });
    await link.round();
    await new Promise((resolve) => setImmediate(resolve));
    expect(read.length).toBeLessThan(50);
    link.stop();
  });

  it("publishes a connection that was removed and added again at once", async () => {
    const link = linked();
    for (const [list, count] of [
      [["a"], 1],
      [[], 1],
      [["a"], 2],
    ] as const) {
      connections = list.map((s) => connection(s));
      await link.round();
      await published(count);
    }
  });

  it("sends no tool list that was still being read when the link stopped", async () => {
    let done: (body: HelperCatalogueBody) => void = () => {};
    connections = [connection("a")];
    const link = linked({ catalogue: () => new Promise((resolve) => (done = resolve)) });
    void link.round();
    await vi.waitFor(() => expect(requests).toContain("PUT status"));
    await new Promise((resolve) => setImmediate(resolve));
    link.stop();
    done(catalogueOf("a"));
    await new Promise((resolve) => setImmediate(resolve));
    expect(requests).not.toContain("PUT catalogue");
  });
});

describe("the link's rounds", () => {
  it("fetches changes before the status, and a status that fails does not hold them up", async () => {
    let delivered = 0;
    answers["GET changes"] = async () => Response.json({ changes: [{ statement: "s", signature: "x" }], declined: [] });
    answers["PUT status"] = () => Promise.reject(new TypeError("fetch failed"));
    expect(await linked({ deliver: async () => void delivered++ }).round()).toBe("unsent");
    expect(delivered).toBe(1);
  });

  it.each([
    ["PUT status", {}],
    ["POST ack", { outbox: async () => [{ changeId: "c", version: 1, outcome: "applied" as const }] }],
  ])("goes on fetching changes at the normal pace while %s fails", async (request, over) => {
    vi.useFakeTimers();
    answers[request] = () => Promise.reject(new TypeError("fetch failed"));
    const link = linked(over);
    link.kick();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests.filter((r) => r === "GET changes")).toHaveLength(3);
    link.stop();
  });

  it("sends no further answer in a round after one failed, and fetches", async () => {
    answers["POST ack"] = () => Promise.reject(new TypeError("timed out"));
    const outbox = async () => ["c1", "c2", "c3"].map((changeId) => ({ changeId, version: 1, outcome: "applied" as const }));
    expect(await linked({ outbox }).round()).toBe("unsent");
    expect(requests.slice(0, 2)).toEqual(["POST ack", "GET changes"]);
  });

  it("goes on to the next answer when the hub refuses one", async () => {
    const taken: string[] = [];
    answers["POST ack"] = async (init) => new Response("{}", { status: String(init?.body).includes('"c1"') ? 400 : 200 });
    const outbox = async () => ["c1", "c2"].map((changeId) => ({ changeId, version: 1, outcome: "applied" as const }));
    expect(await linked({ outbox, taken: async (ack) => void taken.push(ack.changeId) }).round()).toBe("unsent");
    expect(taken).toEqual(["c2"]);
  });

  it("answers a refused request to file with its 401, so that it reads as not taken", async () => {
    answers["PUT ask"] = async () => new Response("{}", { status: 401 });
    expect(await linked().putAsk({ id: "ask-1", user: "alpha" } as never)).toBe(401);
  });

  it("marks that the hub refuses the helper until it is taken again", async () => {
    const marks: [string, boolean][] = [];
    const link = linked({}, (mark, on) => void marks.push([mark, on]));
    answers["GET changes"] = async () => new Response("{}", { status: 401 });
    await link.round();
    delete answers["GET changes"];
    await link.round();
    expect(marks).toEqual([
      ["refused", true],
      ["refused", false],
    ]);
  });

  it("marks a hub that sends a change older than the helper's version", async () => {
    const marks: [string, boolean][] = [];
    const change = { statement: JSON.stringify({ version: 3 }), signature: "A".repeat(86) };
    answers["GET changes"] = async () => Response.json({ changes: [change], declined: [] });
    const deliver = async () => ({ changeId: "c1", version: 5, outcome: "refused" as const, code: "wrong-version" as const });
    await linked({ deliver }, (mark, on) => void marks.push([mark, on])).round();
    expect(marks).toContainEqual(["behind", true]);
  });

  it("goes on calling when a line cannot be logged", async () => {
    vi.useFakeTimers();
    const link = createLink({
      link: { url: "https://hub.example.test", token: "t".repeat(40) },
      log: () => {
        throw new Error("log is closed");
      },
      service: {
        deliver: async () => undefined,
        outbox: async () => [],
        taken: async () => {},
        report: () => status,
        connections: () => [],
        catalogue: async () => catalogueOf("a"),
      },
    });
    link.kick();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests.filter((r) => r === "GET changes")).toHaveLength(2);
    link.stop();
  });

  it("asks the hub for nothing and does not claim to be in touch when the helper's state cannot be used", async () => {
    await linked({ report: () => undefined }).round();
    expect(requests).toEqual([]);
    expect(logged.join()).not.toContain("in touch");
    expect(logged.join()).toContain("state cannot be used");
  });

  it("goes on calling after a 401, every five minutes, and says so once", async () => {
    vi.useFakeTimers();
    answers["GET changes"] = async () => new Response("{}", { status: 401 });
    const link = linked();
    const tried = () => requests.filter((r) => r === "GET changes").length;
    link.kick();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(tried()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(tried()).toBe(3);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("Keys are still held on this computer");
    delete answers["GET changes"];
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(logged[1]).toContain("in touch");
    link.stop();
  });

  it("runs once more at once after a kick during a round, and never after stop", async () => {
    vi.useFakeTimers();
    let release: () => void = () => {};
    answers["GET changes"] = () => new Promise((resolve) => (release = () => resolve(Response.json({ changes: [], declined: [] }))));
    const link = linked();
    const tried = () => requests.filter((r) => r === "GET changes").length;
    link.kick();
    await vi.advanceTimersByTimeAsync(0);
    link.kick();
    delete answers["GET changes"];
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(tried()).toBe(2);
    link.stop();
    link.kick();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(tried()).toBe(2);
  });
});

describe("the link and asks", () => {
  const body = (id: string) => ({ id, user: "alpha" }) as never;
  const asks = (open: boolean, over: Partial<NonNullable<LinkedService["asks"]>> = {}) => ({
    declined: () => {},
    reports: () => [],
    taken: () => {},
    open: () => open,
    sync: async () => {},
    ...over,
  });

  it("hands on what the owner declined, and reports each ask until the hub takes it or refuses it for good", async () => {
    const declined: string[][] = [];
    const taken: string[] = [];
    answers["GET changes"] = async () => Response.json({ changes: [], declined: ["ask-9"] });
    answers["PUT ask"] = async (init) => {
      const { id } = JSON.parse(init!.body as string) as { id: string };
      return new Response("{}", { status: { "ask-1": 200, "ask-2": 409, "ask-3": 500 }[id]! });
    };
    const over = asks(false, {
      declined: (ids) => void declined.push(ids),
      reports: () => [body("ask-1"), body("ask-2"), body("ask-3")],
      taken: (b) => void taken.push(b.id),
    });
    expect(await linked({ asks: over }).round()).toBe("unsent");
    expect([declined, taken]).toEqual([[["ask-9"]], ["ask-1", "ask-2"]]);
  });

  it("tells the hub its status also when a report of an ask goes wrong, and stops reporting asks only without a reply", async () => {
    const put: string[] = [];
    answers["PUT ask"] = async (init) => {
      const { id } = JSON.parse(init!.body as string) as { id: string };
      put.push(id);
      if (id === "ask-1") return new Response("no json");
      throw new TypeError("fetch failed");
    };
    const over = asks(false, { reports: () => [body("ask-1"), body("ask-2"), body("ask-3")] });
    expect(await linked({ asks: over }).round()).toBe("unsent");
    expect([put, requests.includes("PUT status")]).toEqual([["ask-1", "ask-2"], true]);
  });

  it("asks the hub every five seconds while an ask is open", async () => {
    vi.useFakeTimers();
    const link = linked({ asks: asks(true) });
    link.kick();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(requests.filter((r) => r === "GET changes")).toHaveLength(3);
    link.stop();
  });

  it("tells the hub an unchanged status only every thirty seconds while an ask is open, a changed one at once", async () => {
    vi.useFakeTimers();
    let version = 0;
    const link = linked({ asks: asks(true), report: () => ({ ...status, version }) });
    const told = () => requests.filter((r) => r === "PUT status").length;
    link.kick();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(told()).toBe(3);
    version = 1;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(told()).toBe(4);
    link.stop();
  });

  it("comes back within five seconds once a new ask is filed", async () => {
    vi.useFakeTimers();
    let open = false;
    const link = linked({ asks: asks(false, { open: () => open }) });
    link.kick();
    await vi.advanceTimersByTimeAsync(0);
    open = true;
    expect(await link.putAsk(body("ask-1"))).toBe(200);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests.filter((r) => r === "GET changes")).toHaveLength(2);
    link.stop();
  });
});

it("keeps the path of a hub behind a proxy, for the enrolment and in the saved link", async () => {
  const state = mkdtempSync(join(tmpdir(), "wfh-path-"));
  try {
    const publicKey = await initState(join(state, "s"), "helper-1");
    const signer = generateKeyPairSync("ed25519").publicKey;
    const fingerprint = createHash("sha256")
      .update(signer.export({ type: "spki", format: "der" }))
      .digest("hex");
    const called: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      called.push(url);
      const { hostId, helperId } = JSON.parse(init.body as string);
      const sealedToken = await seal(publicKey, { ...helperTokenSealContext({ hostId, helperId }), key: "t".repeat(43), issuedAt: 0 });
      return Response.json({ hubKey: signer.export({ type: "spki", format: "pem" }), sealedToken });
    });
    const identity = { hostId: "h1", wolves: [{ user: "alpha", wolfIds: ["w1"] }] };
    const { helperId } = await enrol(join(state, "s"), identity, { url: "https://hub.example.test/hub/", fingerprint, code: "0".repeat(24) });
    takeEnrolment(join(state, "s"), helperId);
    expect([called, readLink(join(state, "s"))?.url]).toEqual([["https://hub.example.test/hub/v1/helper/enrol"], "https://hub.example.test/hub"]);
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

describe("enrolling when the hub does not answer properly", () => {
  let dir = "";
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "wfh-enrol-"))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it.each([
    ["another computer", { hostId: "h2" }],
    ["another helper", { helperId: "helper-other" }],
  ])("keeps nothing when the token was sealed for %s", async (_what, wrong) => {
    const state = join(dir, "state");
    const publicKey = await initState(state, "helper-1");
    const signer = generateKeyPairSync("ed25519").publicKey;
    const hubKey = signer.export({ type: "spki", format: "pem" });
    const fingerprint = createHash("sha256")
      .update(signer.export({ type: "spki", format: "der" }))
      .digest("hex");
    answers["POST enrol"] = async (init) => {
      const { hostId, helperId } = JSON.parse(init!.body as string);
      const context = helperTokenSealContext({ hostId, helperId, ...wrong });
      const sealedToken = await seal(publicKey, { ...context, key: "t".repeat(43), issuedAt: 0 });
      return Response.json({ hubKey, sealedToken });
    };
    const identity = { hostId: "h1", wolves: [{ user: "alpha", wolfIds: ["w1"] }] };
    const enrolment = { url: "https://hub.example.test", fingerprint, code: "0".repeat(24) };
    await expect(enrol(state, identity, enrolment)).rejects.toThrow("could not open the hub's token");
    expect(existsSync(join(state, "enrolment.json"))).toBe(false);
  });

  it("keeps nothing when the hub's key does not have the fingerprint given", async () => {
    const state = join(dir, "state");
    const publicKey = await initState(state, "helper-1");
    const hubKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" });
    answers["POST enrol"] = async (init) => {
      const { hostId, helperId } = JSON.parse(init!.body as string);
      const sealedToken = await seal(publicKey, { ...helperTokenSealContext({ hostId, helperId }), key: "t".repeat(43), issuedAt: 0 });
      return Response.json({ hubKey, sealedToken });
    };
    const identity = { hostId: "h1", wolves: [{ user: "alpha", wolfIds: ["w1"] }] };
    const enrolment = { url: "https://hub.example.test", fingerprint: "0".repeat(64), code: "0".repeat(24) };
    await expect(enrol(state, identity, enrolment)).rejects.toThrow("does not have that fingerprint");
    expect(existsSync(join(state, "enrolment.json"))).toBe(false);
  });

  it.each(["http://hub.example.test", "http://localhost:3142"])("sends nothing to a hub at %s", async (url) => {
    const state = join(dir, "state");
    await initState(state, "helper-1");
    const identity = { hostId: "h1", wolves: [{ user: "alpha", wolfIds: ["w1"] }] };
    const enrolment = { url, fingerprint: "0".repeat(64), code: "0".repeat(24) };
    await expect(enrol(state, identity, enrolment)).rejects.toThrow("must start with https://");
    expect(requests).toEqual([]);
  });

  it("says that the hub could not be reached when its reply stops half way for too long", async () => {
    const state = join(dir, "state");
    await initState(state, "helper-1");
    const late = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(late.signal);
    const half = new ReadableStream({
      pull(stream) {
        late.abort();
        stream.error(late.signal.reason);
      },
    });
    answers["POST enrol"] = async () => new Response(half);
    const identity = { hostId: "h1", wolves: [{ user: "alpha", wolfIds: ["w1"] }] };
    const enrolment = { url: "https://hub.example.test", fingerprint: "0".repeat(64), code: "0".repeat(24) };
    await expect(enrol(state, identity, enrolment)).rejects.toThrow("could not be reached");
    vi.restoreAllMocks();
  });

  it.each([
    ["is too busy", () => new Response("{}", { status: 429 }), "cannot take an enrolment right now"],
    ["fails", () => new Response("{}", { status: 503 }), "cannot take an enrolment right now"],
    ["cannot read a helper record", () => new Response("{}", { status: 409 }), "a record on the hub cannot be read"],
    ["sends no JSON", () => new Response("<html>"), "reply cannot be used"],
    ["sends too much", () => new Response(" ".repeat(20_000)), "reply cannot be used"],
    ["sends something else", () => Response.json({ hello: 1 }), "reply cannot be used"],
  ])("says so in a sentence of its own when the hub %s", async (_what, reply, said) => {
    const state = join(dir, "state");
    await initState(state, "helper-1");
    answers["POST enrol"] = async () => reply();
    const identity = { hostId: "h1", wolves: [{ user: "alpha", wolfIds: ["w1"] }] };
    const enrolment = { url: "https://hub.example.test", fingerprint: "0".repeat(64), code: "0".repeat(24) };
    await expect(enrol(state, identity, enrolment)).rejects.toThrow(said);
  });
});
