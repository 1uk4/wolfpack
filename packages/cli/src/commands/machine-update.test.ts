import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { V1ClientError, type MachineOps, type V1Api } from "@wolfpack/client";
import { createMockV1Client } from "@wolfpack/client/mock";
import { toExit } from "../cli/errors.js";
import { machineAdd, machineStatus, updateApply, updateStatus } from "./machine-update.js";
import type { SdkDeps } from "./sdk-groups.js";

const calls: unknown[] = [];
const mints: unknown[] = [];
function deps(over: { status?: () => Promise<unknown>; command?: (a: unknown) => Promise<unknown>; mint?: () => Promise<unknown> } = {}) {
  const out: string[] = [];
  const base = createMockV1Client();
  const client = {
    ...base,
    machines: {
      ...base.machines,
      command:
        over.command ??
        (async (a: unknown) => {
          calls.push(a);
          return { id: "c1", ok: true };
        }),
    },
    pack: {
      get: async () => ({ revision: 3, etag: '"e1"', pack: { machines: { acme: { roles: ["hub"], channel: "stable" } } } }),
      patch: async (a: unknown, extra: unknown) => {
        calls.push({ patch: a, extra });
        return { revision: 4, etag: '"e2"', pack: {} };
      },
    },
    identity: {
      ...base.identity,
      mintPairingCode:
        over.mint ??
        (async (a: unknown) => {
          mints.push(a);
          return { code: "ABCD-1234", expiresAt: "2026-12-02T10:00:00Z" };
        }),
    },
  } as unknown as V1Api;
  const ops = { status: over.status ?? (async () => ({ wolves: [] })) } as unknown as MachineOps;
  const d: SdkDeps = { client, ops, hub: { baseUrl: "https://hub.test", token: "SECRET-TOKEN" }, write: (s) => out.push(s), confirm: async () => true };
  return { d, out };
}
const io = { json: false, yes: false };
const exitOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 0;
  } catch (e) {
    return toExit(e).exitCode;
  }
};

describe("update apply", () => {
  it("sends update.run and says it was started, with the command id; a failed command exits 1 with no output; --version is refused", async () => {
    const { d, out } = deps();
    expect(await exitOf(updateApply(d, io, "alpha"))).toBe(0);
    expect(calls.at(-1)).toEqual({ path: { id: "alpha" }, body: { kind: "update.run" } });
    expect(out.join("")).toContain("started");
    expect(out.join("")).toContain("c1");
    expect(out.join("")).not.toContain("applying");
    const failed = deps({ command: async () => ({ id: "c3", ok: false, code: "timeout", message: "no answer" }) });
    expect(await exitOf(updateApply(failed.d, io, "alpha"))).toBe(1);
    expect(failed.out.join("")).toBe("");
    const before = calls.length;
    expect(await exitOf(updateApply(d, io, "alpha", "1.2.3"))).toBe(2);
    expect(calls.length).toBe(before);
  });
  it("exits 8 when the hub says the machine is offline (not sent), instead of reporting success", async () => {
    const { d } = deps({ command: async () => ({ id: "c2", ok: false, code: "not_sent_offline", message: "alpha is offline" }) });
    expect(await exitOf(updateApply(d, io, "alpha"))).toBe(8);
  });
});

describe("machine add", () => {
  it("mints a machine:<name> pairing code and prints the one-line install built from the hub URL, never a token", async () => {
    const { d, out } = deps();
    await machineAdd(d, io, "ranger");
    const text = out.join("");
    expect(mints.at(-1)).toEqual({ body: { label: "ranger", scope: "machine:ranger" } });
    expect(text).toContain("curl -fsSL 'https://hub.test/v1/install' | sh -s -- --hub 'https://hub.test' --code 'ABCD-1234'");
    expect(text).not.toContain("SECRET-TOKEN");
    const { d: d2, out: out2 } = deps();
    await machineAdd(d2, io, "howler", { hubUrl: "https://hub.example.test/" });
    expect(out2.join("")).toContain("curl -fsSL 'https://hub.example.test/v1/install' | sh -s -- --hub 'https://hub.example.test' --code 'ABCD-1234'");
  });
  it("refuses a plain-http public hub URL, asks for --hub-url when the hub is loopback or a socket, accepts a private http URL, and rejects shell characters; the refusals touch nothing", async () => {
    const before = calls.length;
    const beforeMints = mints.length;
    const at = (baseUrl: string, opts: { hubUrl?: string } = {}) => {
      const { d } = deps();
      d.hub.baseUrl = baseUrl;
      return machineAdd(d, io, "ranger", opts).then(
        () => undefined,
        (e: unknown) => e,
      );
    };
    expect(await at("http://hub.example.test")).toMatchObject({ message: expect.stringContaining("plain http") });
    expect(await at("http://127.0.0.1:3142")).toMatchObject({ message: expect.stringContaining("--hub-url") });
    expect(await at("http://localhost:3142")).toMatchObject({ message: expect.stringContaining("--hub-url") });
    expect(await at("unix:///run/hub.sock")).toMatchObject({ message: expect.stringContaining("--hub-url") });
    expect(await at("https://hub.test", { hubUrl: "https://x.test/';rm -rf ~;'" })).toMatchObject({ message: expect.stringContaining("characters") });
    expect(calls.length).toBe(before);
    expect(mints.length).toBe(beforeMints);
    expect(await at("http://192.168.1.20:3142")).toBeUndefined();
    expect(await at("http://127.0.0.1:3142", { hubUrl: "https://hub.example.test" })).toBeUndefined();
  });
  it("writes the machine into the pack with If-Match, defaults worker and stable, and honours --roles and --channel", async () => {
    const { d } = deps();
    await machineAdd(d, io, "ranger");
    expect(calls.at(-1)).toEqual({
      patch: { body: { patch: { machines: { ranger: { roles: ["worker"], channel: "stable" } } } } },
      extra: { ifMatch: '"e1"' },
    });
    await machineAdd(d, io, "howler", { roles: ["worker", "console"], channel: "main" });
    expect(calls.at(-1)).toMatchObject({ patch: { body: { patch: { machines: { howler: { roles: ["worker", "console"], channel: "main" } } } } } });
  });
  it("carries a given --channel into the printed install line", async () => {
    const { d, out } = deps();
    await machineAdd(d, io, "ranger", { channel: "main" });
    expect(out.join("")).toContain("--code 'ABCD-1234' --channel main");
  });
  it("refuses a machine that is already in the pack, and writes nothing", async () => {
    const { d } = deps();
    const before = calls.length;
    expect(await toExit(await machineAdd(d, io, "acme").catch((e: unknown) => e))).toMatchObject({ code: "conflict" });
    expect(calls.length).toBe(before);
  });
  it("when the pairing code fails after the machine was added, the error says it is unpaired and how to retry or remove it", async () => {
    const { d } = deps({
      mint: async () => {
        throw new V1ClientError("unavailable", "hub down");
      },
    });
    const err = await machineAdd(d, io, "ranger").catch((e: unknown) => toExit(e));
    expect(err).toMatchObject({ code: "unavailable" });
    expect((err as { message: string }).message).toMatch(
      /machine ranger was added to the pack but is not paired.*pack edit machines\.ranger=null.*unknown machine.*move or retire those wolves first/s,
    );
    expect((err as { message: string }).message).toContain("hub down");
  });
});
describe("update status", () => {
  it("prints one row per component and machine, with - for a version the machine has not reported", async () => {
    const { d, out } = deps();
    const row = { channel: "stable", notesUrl: null, state: null, online: true, commands: [] };
    d.client = {
      ...d.client,
      updates: {
        get: async () => ({
          channel: "stable",
          checkedAt: null,
          outdated: true,
          components: [
            { ...row, name: "hubd", machine: null, current: "0.3.0", available: null },
            { ...row, name: "workerd", machine: "alpha", current: null, available: "0.2.0" },
          ],
        }),
      },
    } as unknown as V1Api;
    await updateStatus(d, io);
    const lines = out.join("").split("\n");
    expect(lines.find((l) => l.startsWith("hubd"))).toMatch(/^hubd\s+-\s+0\.3\.0\s+-\s*$/);
    expect(lines.find((l) => l.startsWith("workerd"))).toMatch(/^workerd\s+alpha\s+-\s+0\.2\.0\s*$/);
  });
});

describe("machine status", () => {
  it("exits 8 when the machine is offline", async () => {
    const { d } = deps({
      status: async () => {
        throw new V1ClientError("machine_offline", "offline");
      },
    });
    expect(await exitOf(machineStatus(d, io, "alpha"))).toBe(8);
  });
});

describe("no SSH in the CLI", () => {
  it("no source file spawns or names ssh, scp or rsync, except the legacy kb tool, its helper and the ro-setup files", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const legacyKb = new Set(["commands/kb.ts", "core/ssh-helper.ts"]);
    const roSetup = new Set(["commands/machine-ro.ts", "core/ro-account.ts"]); // (work-wolfpack-N4QCAlo: creating the read-only account on a remote host is remote access by design)
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) {
          walk(p);
          continue;
        }
        const rel = relative(root, p);
        if (!rel.endsWith(".ts") || rel.endsWith(".test.ts") || legacyKb.has(rel) || roSetup.has(rel)) continue;
        if (/["'`](ssh|scp|rsync)["'`]|ssh-helper/.test(readFileSync(p, "utf8"))) hits.push(rel);
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });
});
