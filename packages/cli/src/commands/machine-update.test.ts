import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { V1ClientError, type MachineOps, type V1Api } from "@wolfpack/client";
import { createMockV1Client } from "@wolfpack/client/mock";
import { toExit } from "../cli/errors.js";
import { machineAdd, machineStatus, updateApply } from "./machine-update.js";
import type { SdkDeps } from "./sdk-groups.js";

const calls: unknown[] = [];
function deps(over: { status?: () => Promise<unknown>; command?: (a: unknown) => Promise<unknown> } = {}) {
  const out: string[] = [];
  const base = createMockV1Client();
  const client = {
    ...base,
    machines: {
      ...base.machines,
      create: async () => ({ id: "ranger", name: "ranger" }),
      command: over.command ?? (async (a: unknown) => { calls.push(a); return { commandId: "c1" }; }),
    },
    identity: { ...base.identity, mintPairingCode: async () => ({ code: "ABCD-1234", expiresAt: "2026-12-02T10:00:00Z" }) },
  } as unknown as V1Api;
  const ops = { status: over.status ?? (async () => ({ wolves: [] })) } as unknown as MachineOps;
  const d: SdkDeps = { client, ops, hub: { baseUrl: "http://hub.test", token: "SECRET-TOKEN" }, write: (s) => out.push(s), confirm: async () => true };
  return { d, out };
}
const io = { json: false, yes: false };
const exitOf = async (p: Promise<unknown>) => { try { await p; return 0; } catch (e) { return toExit(e).exitCode; } };

describe("update apply", () => {
  it("sends update.apply with the version to the machine and exits 0", async () => {
    const { d } = deps();
    expect(await exitOf(updateApply(d, io, "alpha", "1.2.3"))).toBe(0);
    expect(calls.at(-1)).toEqual({ path: { id: "alpha" }, body: { command: "update.apply", args: { version: "1.2.3" } } });
  });
});

describe("machine add", () => {
  it("prints the pairing code and the one-liner placeholder, never a token", async () => {
    const { d, out } = deps();
    await machineAdd(d, io, "ranger");
    const text = out.join("");
    expect(text).toContain("ABCD-1234");
    expect(text).toContain("one-liner arrives with F5");
    expect(text).not.toContain("SECRET-TOKEN");
  });
});

describe("machine status", () => {
  it("exits 8 when the machine is offline", async () => {
    const { d } = deps({ status: async () => { throw new V1ClientError("machine_offline", "offline"); } });
    expect(await exitOf(machineStatus(d, io, "alpha"))).toBe(8);
  });
});

describe("no SSH in the CLI", () => {
  it("no source file spawns or names ssh, scp or rsync, except the legacy kb tool and its helper", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const legacyKb = new Set(["commands/kb.ts", "ssh-helper.ts"]);
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { walk(p); continue; }
        const rel = relative(root, p);
        if (!rel.endsWith(".ts") || rel.endsWith(".test.ts") || legacyKb.has(rel)) continue;
        if (/["'`](ssh|scp|rsync)["'`]|ssh-helper/.test(readFileSync(p, "utf8"))) hits.push(rel);
      }
    };
    walk(root);
    expect(hits).toEqual([]);
  });
});
