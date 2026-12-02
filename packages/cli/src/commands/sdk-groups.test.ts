import { describe, expect, it } from "vitest";
import { V1ClientError, type V1Api } from "@wolfpack/client";
import { createMockV1Client } from "@wolfpack/client/mock";
import { toExit } from "../cli/errors.js";
import { UsageError } from "../cli/parse.js";
import { machineRm, packApply, wolfLs, wolfRestart, workspaceDoctor, type SdkDeps } from "./sdk-groups.js";

/** The mock client serves wolves.list only; restart and machines.delete get a stand-in at the SDK boundary. */
function deps(over: { restart?: () => Promise<unknown>; fetch?: typeof fetch } = {}) {
  const out: string[] = [];
  const base = createMockV1Client();
  const client = {
    ...base,
    wolves: { ...base.wolves, restart: over.restart ?? (async () => ({ restarting: true })) },
    machines: { ...base.machines, delete: async () => ({ ok: true }) },
  } as unknown as V1Api;
  const d: SdkDeps = {
    client, ops: {} as never, hub: { baseUrl: "http://hub.test", token: "tok" }, fetch: over.fetch,
    write: (s) => out.push(s), confirm: async () => true,
  };
  return { d, out };
}
const io = { json: false, yes: false };
const exitOf = async (p: Promise<unknown>) => { try { await p; return { exitCode: 0, code: "", message: "" }; } catch (e) { return toExit(e); } };

describe("wolf ls", () => {
  it("under --json prints exactly what wolves.list returned", async () => {
    const { d, out } = deps();
    await wolfLs(d, { json: true, yes: false });
    expect(JSON.parse(out.join(""))).toEqual({ items: [{ id: "ranger", name: "ranger" }, { id: "lu", name: "lu" }], next: null });
  });
});

describe("wolf restart", () => {
  it("restarts the named wolf and exits 0", async () => {
    const { d, out } = deps();
    expect((await exitOf(wolfRestart(d, io, "alpha"))).exitCode).toBe(0);
    expect(out.join("")).toContain("alpha");
  });
  it("exits 8 when the machine is offline", async () => {
    const { d } = deps({ restart: async () => { throw new V1ClientError("machine_offline", "machine is offline"); } });
    expect((await exitOf(wolfRestart(d, io, "alpha"))).exitCode).toBe(8);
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

describe("--json with a prompt", () => {
  it("machine rm with --json and no --yes is a usage error", async () => {
    const { d } = deps();
    await expect(machineRm(d, { json: true, yes: false }, "m1")).rejects.toBeInstanceOf(UsageError);
  });
});

describe("pack apply", () => {
  it("rejects a missing --file as a usage error (exit 2)", async () => {
    const { d } = deps();
    expect((await exitOf(packApply(d, io, undefined))).exitCode).toBe(2);
  });
});
