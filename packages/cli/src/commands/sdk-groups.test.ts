import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { V1ClientError, type V1Api } from "@wolfpack/client";
import { createMockV1Client } from "@wolfpack/client/mock";
import { toExit } from "../cli/errors.js";
import { UsageError } from "../cli/parse.js";
import { machineLs, packApply, packEdit, packInit, parseSets, presenceShow, wolfAdd, wolfLs, wolfModels, wolfPrompt, wolfRestart, wolfRetire, wolfSet, workspaceAdd, workspaceDoctor, workspaceRm, type SdkDeps } from "./sdk-groups.js";

type Call = { op: string; args?: unknown; ifMatch?: string };
/** A fake hub client: the pack routes with an etag that moves on every write, so a stale If-Match is a 409 like the real hub's. */
function deps(over: { fetch?: typeof fetch; stale?: boolean; presence?: unknown; restart?: (a?: unknown) => Promise<unknown>; emptyPack?: boolean } = {}) {
  const out: string[] = [];
  const calls: Call[] = [];
  const base = createMockV1Client();
  let etag = '"e1"';
  const write = (op: string) => async (args?: unknown, extra?: { ifMatch?: string }) => {
    calls.push({ op, args, ifMatch: extra?.ifMatch });
    if (over.stale || extra?.ifMatch !== etag) throw new V1ClientError("precondition_failed", "the pack changed since it was read", { etag: '"e2"' }, undefined, 409);
    etag = `"e${calls.length + 1}"`;
    return { revision: 4, etag, wolf: { name: "alpha", machine: "ranger" }, reassigned: ["w1"], released: ["w2"], pack: {} };
  };
  const client = {
    ...base,
    pack: {
      get: async () => ({ revision: 3, etag, pack: over.emptyPack ? {} : { models: { fast: { model: "m" } } } }),
      patch: write("pack.patch"), put: write("pack.put"),
    },
    wolves: {
      ...base.wolves,
      get: async () => ({ revision: 3, etag, wolf: { name: "alpha", machine: "ranger", tiers: { fast: { model: "haiku-x" } } } }),
      create: write("wolves.create"), update: write("wolves.update"), retire: write("wolves.retire"),
      restart: over.restart ?? (async () => ({ restarting: true })),
      listPrompts: async () => ({ prompts: [{ id: "persona", source: "default", editable: true, etag: '"e1"' }, { id: "tools", source: "default", editable: false, etag: '"x"' }] }),
      putPrompts: write("wolves.putPrompts"),
    },
    machines: { ...base.machines, list: async () => ({ revision: 3, etag, machines: [{ name: "ranger", link: "online" }] }) },
    presence: { get: async () => over.presence },
  } as unknown as V1Api;
  const d: SdkDeps = {
    client, ops: {} as never, hub: { baseUrl: "http://hub.test", token: "tok" }, fetch: over.fetch,
    write: (s) => out.push(s), confirm: async () => true,
  };
  return { d, out, calls };
}
const io = { json: false, yes: false };
const exitOf = async (p: Promise<unknown>) => { try { await p; return { exitCode: 0, code: "", message: "" }; } catch (e) { return toExit(e); } };

describe("wolf ls", () => {
  it("under --json prints exactly what wolves.list returned", async () => {
    const { d, out } = deps();
    await wolfLs(d, { json: true, yes: false });
    expect(JSON.parse(out.join(""))).toEqual({ items: [{ id: "ranger", name: "ranger", state: "online", status: "online" }, { id: "lu", name: "lu", state: "online", status: "online" }], next: null });
  });
});

describe("pack writes", () => {
  it("wolf set sends the dotted keys as a merge patch with the etag it just read", async () => {
    const { d, calls } = deps();
    await wolfSet(d, io, "alpha", ["tiers.fast.model=sonnet-x", "notes=null"]);
    expect(calls).toEqual([{ op: "wolves.update", args: { path: { name: "alpha" }, body: { tiers: { fast: { model: "sonnet-x" } }, notes: null } }, ifMatch: '"e1"' }]);
  });
  it("pack edit and wolf add each carry the etag they read", async () => {
    const { d, calls } = deps();
    await packEdit(d, io, ["models.fast.model=x"]);
    await wolfAdd(d, io, "howler", "ranger");
    expect(calls.map((c) => [c.op, c.ifMatch])).toEqual([["pack.patch", '"e1"'], ["wolves.create", '"e2"']]);
    expect(calls[0]!.args).toEqual({ body: { patch: { models: { fast: { model: "x" } } } } });
  });
  it("a stale etag is reported as a conflict, with no retry", async () => {
    const { d, calls } = deps({ stale: true });
    const e = await exitOf(wolfSet(d, io, "alpha", ["notes=x"]));
    expect(e.code).toBe("conflict");
    expect(e.message).toContain("changed");
    expect(calls).toHaveLength(1);
  });
  it("wolf retire shows what was reassigned and released", async () => {
    const { d, out, calls } = deps();
    await wolfRetire(d, io, "alpha");
    expect(calls[0]!.ifMatch).toBe('"e1"');
    expect(out.join("")).toContain("reassigned: w1");
    expect(out.join("")).toContain("released: w2");
  });
});

describe("conflicts and other pack writes", () => {
  it("the conflict message carries the current etag the hub returned", async () => {
    const { d } = deps({ stale: true });
    expect((await exitOf(wolfSet(d, io, "alpha", ["notes=x"]))).message).toContain('"e2"');
  });
  it("wolf add reports a stale pack as a conflict too", async () => {
    const { d } = deps({ stale: true });
    expect((await exitOf(wolfAdd(d, io, "howler", "ranger"))).code).toBe("conflict");
  });
  it("pack apply and pack init send the etag they read", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cli-pack-")), "pack.json");
    writeFileSync(file, JSON.stringify({ models: {} }));
    const a = deps();
    await packApply(a.d, io, file);
    expect(a.calls).toMatchObject([{ op: "pack.put", ifMatch: '"e1"' }]);
    const i = deps({ emptyPack: true });
    await packInit(i.d, io);
    expect(i.calls).toMatchObject([{ op: "pack.put", ifMatch: '"e1"' }]);
  });
});

describe("parseSets", () => {
  it("types values as JSON, keeps other text as a string, and a quoted value stays a string", () => {
    expect(parseSets(["a=1", "b=true", "c=null", "d=hello", 'e="1.0"', "f.g=[1]"])).toEqual({ a: 1, b: true, c: null, d: "hello", e: "1.0", "f.g": [1] });
  });
  it("rejects __proto__, constructor and prototype segments", () => {
    for (const k of ["__proto__.x", "a.constructor", "prototype"]) expect(() => parseSets([`${k}=1`])).toThrow(UsageError);
  });
  it("rejects a key that is both a value and an object", () => {
    expect(() => parseSets(["a=1", "a.b=2"])).toThrow(UsageError);
    expect(() => parseSets(["a.b=2", "a=1"])).toThrow(UsageError);
  });
});

describe("wolf restart", () => {
  it("restarts the named wolf, prints restarting and exits 0 (the route path is asserted in client.test)", async () => {
    const seen: unknown[] = [];
    const { d, out } = deps({ restart: async (a?: unknown) => { seen.push(a); return { restarting: true }; } });
    expect((await exitOf(wolfRestart(d, io, "alpha"))).exitCode).toBe(0);
    expect(seen).toEqual([{ path: { name: "alpha" } }]);
    expect(out.join("")).toMatch(/alpha restarting/);
  });
  it("exits 8 when the machine is offline", async () => {
    const { d } = deps({ restart: async () => { throw new V1ClientError("machine_offline", "machine is offline"); } });
    expect((await exitOf(wolfRestart(d, io, "alpha"))).exitCode).toBe(8);
  });
});

describe("wolf prompt", () => {
  it("lists the prompts", async () => {
    const { d, out } = deps();
    await wolfPrompt(d, io, "alpha", {});
    expect(out.join("")).toMatch(/persona\s+default\s+yes/);
  });
  it("--put sends the prompt's own etag as If-Match and the file text to that prompt id", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cli-prompt-")), "p.md");
    writeFileSync(file, "be brief");
    const { d, calls } = deps();
    await wolfPrompt(d, io, "alpha", { put: "persona", file });
    expect(calls).toEqual([{ op: "wolves.putPrompts", args: { path: { name: "alpha", id: "persona" }, body: { text: "be brief" } }, ifMatch: '"e1"' }]);
  });
  it("--put on a read-only prompt is a usage error", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cli-prompt-")), "p.md");
    writeFileSync(file, "x");
    const { d } = deps();
    expect((await exitOf(wolfPrompt(d, io, "alpha", { put: "tools", file }))).exitCode).toBe(2);
  });
});

describe("wolf models", () => {
  it("lists the tiers of the pack wolf entry", async () => {
    const { d, out } = deps();
    await wolfModels(d, io, "alpha");
    expect(out.join("")).toMatch(/fast\s+haiku-x/);
  });
});

describe("machine ls", () => {
  it("reads the machines list of the pack reply and shows the link", async () => {
    const { d, out } = deps();
    await machineLs(d, io);
    expect(out.join("")).toMatch(/ranger\s+online/);
  });
});

describe("presence", () => {
  const presence = {
    machines: [{ id: "h1", machine: "ranger", link: "online", at: 1, ageS: 5, versions: {}, entries: [] }, { id: "h2", machine: "acme", link: "offline", at: 1, ageS: 900, versions: {}, entries: [] }],
    wolves: [{ machine: "ranger", name: "alpha", state: "online", threads: [{ id: "t1", focus: { workspace: "demo", itemId: "i1", since: 1 } }] }],
    consoles: [], hub: { machine: "ranger", entry: {} },
  };
  it("shows machines online or offline with last seen, and wolves with their focus", async () => {
    const { d, out } = deps({ presence });
    await presenceShow(d, io);
    const text = out.join("");
    expect(text).toMatch(/ranger\s+online\s+5s ago/);
    expect(text).toMatch(/acme\s+offline\s+15m ago/);
    expect(text).toMatch(/alpha\s+online\s+demo\/i1/);
  });
  it("marks a wolf on an offline machine as last known, and ages in days", async () => {
    const stale = { ...presence, machines: [{ ...presence.machines[1]!, machine: "ranger", ageS: 200000 }], wolves: presence.wolves };
    const { d, out } = deps({ presence: stale });
    await presenceShow(d, io);
    expect(out.join("")).toContain("2d ago");
    expect(out.join("")).toContain("offline (last: online)");
  });
  it("under --json passes the hub value through", async () => {
    const { d, out } = deps({ presence });
    await presenceShow(d, { json: true, yes: false });
    expect(JSON.parse(out.join(""))).toEqual(presence);
  });
});

describe("workspace doctor", () => {
  it("exits 6 (not_ready) while the hub does not serve the doctor route", async () => {
    const { d } = deps({ fetch: (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch });
    expect((await exitOf(workspaceDoctor(d, io, "demo"))).exitCode).toBe(6);
  });
  it("passes a hub error code through on a 404 (exit 3), and exits 1 unavailable when the hub is unreachable", async () => {
    const hubErr = deps({ fetch: (async () => Response.json({ error: { code: "not_found", message: "no such workspace" } }, { status: 404 })) as unknown as typeof fetch });
    expect(await exitOf(workspaceDoctor(hubErr.d, io, "demo"))).toMatchObject({ exitCode: 3, code: "not_found", message: "no such workspace" });
    const down = deps({ fetch: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch });
    expect(await exitOf(workspaceDoctor(down.d, io, "demo"))).toMatchObject({ exitCode: 1, code: "unavailable" });
  });
  it("prints the findings the route returned and exits 0", async () => {
    const seen: string[] = [];
    const { d, out } = deps({ fetch: (async (u: string) => { seen.push(u); return new Response(JSON.stringify({ findings: [{ text: "idle" }] }), { status: 200 }); }) as unknown as typeof fetch });
    await workspaceDoctor(d, { json: true, yes: false }, "demo");
    expect(seen[0]).toBe("http://hub.test/v1/workspaces/demo/doctor");
    expect(JSON.parse(out.join(""))).toEqual({ findings: [{ text: "idle" }] });
  });
});

describe("workspace add and rm", () => {
  it("create and delete a workspace through the SDK workspace methods, and rm asks first", async () => {
    const { d, out } = deps();
    const seen: unknown[] = [];
    const client = {
      workspaces: {
        create: async (a: unknown) => (seen.push(a), { id: "ranger", name: "ranger", revision: 1, shape: null }),
        delete: async (a: unknown) => (seen.push(a), { deleted: "ranger" }),
      },
    } as unknown as V1Api;
    const sd = { ...d, client };
    await workspaceAdd(sd, { json: true, yes: false }, "ranger", "Ranger");
    await workspaceRm(sd, { json: true, yes: true }, "ranger");
    expect(seen).toEqual([{ body: { name: "ranger", label: "Ranger" } }, { path: { id: "ranger" } }]);
    expect(JSON.parse(out[1]!)).toEqual({ deleted: "ranger" });
    expect((await exitOf(workspaceRm(sd, { json: true, yes: false }, "ranger"))).exitCode).toBe(2);
  });
});

describe("--json with a prompt", () => {
  it("wolf retire with --json and no --yes is a usage error", async () => {
    const { d } = deps();
    await expect(wolfRetire(d, { json: true, yes: false }, "alpha")).rejects.toBeInstanceOf(UsageError);
  });
});

describe("pack apply", () => {
  it("rejects a missing --file as a usage error (exit 2)", async () => {
    const { d } = deps();
    expect((await exitOf(packApply(d, io, undefined))).exitCode).toBe(2);
  });
});
