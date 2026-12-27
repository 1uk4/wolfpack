/** Machine keys at the hub: fingerprint from hello.pubkey, key-change flag, and sealed keys never stored. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { LINK_PROTOCOL_VERSION, parseLinkFrame, type LinkFrame } from "@wolfpack/protocol";
import { keyFingerprint } from "@wolfpack/client/runtime";
import { createTokenStore } from "../auth/auth.js";
import { createHubServer, type HubServer } from "../../server.js";
import { seedTokens } from "../../testing/tokens.js";

let dir = "";
let hub: HubServer;
let store: ReturnType<typeof createTokenStore>;
const open: WebSocket[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PK1 = "A".repeat(43);
const PK2 = "B".repeat(43);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "hubd-mk-"));
  seedTokens(dir);
  hub = await createHubServer({ dataDir: dir, port: 0, authPollMs: 30, commandTimeoutMs: 300 });
  store = createTokenStore(dir);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const w of open.splice(0)) w.terminate();
  await hub.close();
  rmSync(dir, { recursive: true, force: true });
});

function mint(kind: "worker" | "console", hostId?: string) {
  const { code } = store.mintPairingCode({ kind, ...(hostId ? { hostId } : {}) });
  const r = store.redeem(code, "t", kind, hostId);
  if (kind === "console") store.setOwner(r.tokenId, true); // machine commands need an owner device
  return r;
}
async function machine(hostId: string, extra: Record<string, unknown> = {}) {
  const w = mint("worker", hostId);
  const ws = new WebSocket(hub.url.replace("http", "ws") + "/v1/link", { headers: { Authorization: `Bearer ${w.token}` } });
  open.push(ws);
  const frames: LinkFrame[] = [];
  ws.on("message", (d) => {
    const p = parseLinkFrame(d.toString());
    if (p.ok) frames.push(p.frame);
  });
  await new Promise<void>((res, rej) => (ws.once("open", () => res()), ws.once("error", rej)));
  ws.send(JSON.stringify({ t: "hello", v: LINK_PROTOCOL_VERSION, hostId, laptop: false, wolves: [], kbRevisions: {}, ...extra }));
  const end = Date.now() + 4000;
  while (!frames.some((f) => f.t === "welcome")) {
    if (Date.now() > end) throw new Error("no welcome");
    await sleep(15);
  }
  return { ws, frames };
}
const keys = async (token: string) =>
  (await (await fetch(`${hub.url}/v1/machines/keys`, { headers: { Authorization: `Bearer ${token}` } })).json()) as {
    keys: Record<string, { pubkey: string; fingerprint: string; changed: boolean }>;
  };

describe("machine keys", () => {
  it("records the fingerprint of a hello pubkey; the same key again is not a change", async () => {
    const c = mint("console");
    const m = await machine("box", { pubkey: PK1 });
    expect((await keys(c.token)).keys.box).toEqual({ pubkey: PK1, fingerprint: await keyFingerprint(PK1), changed: false });
    m.ws.close();
    await sleep(50);
    await machine("box", { pubkey: PK1 });
    expect((await keys(c.token)).keys.box!.changed).toBe(false);
  });

  it("GET /v1/machines/:id/keys and /v1/kb/domains answer a console, and are refused to a worker token", async () => {
    const c = mint("console");
    const w = mint("worker", "box");
    await machine("box", { pubkey: PK1 });
    const as = (token: string, path: string) => fetch(`${hub.url}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const ok = await as(c.token, "/v1/machines/box/keys");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      keys: [{ name: "pubkey", set: true }],
      machineKey: { publicKey: PK1, fingerprint: await keyFingerprint(PK1), changed: false },
    });
    expect((await as(c.token, "/v1/machines/ghost/keys")).status).toBe(404);
    expect(((await (await as(c.token, "/v1/kb/domains")).json()) as { next: unknown }).next).toBeNull();
    for (const path of ["/v1/machines/box/keys", "/v1/kb/domains", "/v1/kb/domains/wolfpack"]) expect((await as(w.token, path)).status).toBe(403);
  });

  it("raises the key-change flag when a known machine presents another key, until acknowledged", async () => {
    const c = mint("console");
    store.setOwner(c.tokenId, true); // acknowledging a key needs an owner device
    const m = await machine("box", { pubkey: PK1 });
    m.ws.close();
    await sleep(50);
    await machine("box", { pubkey: PK2 });
    expect((await keys(c.token)).keys.box).toMatchObject({ pubkey: PK2, fingerprint: await keyFingerprint(PK2), changed: true });
    const post = (fingerprint: string) =>
      fetch(`${hub.url}/v1/machines/box/key/ack`, {
        method: "POST",
        headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ fingerprint }),
      });
    // The ack names the fingerprint being accepted: one that is not the current key's is refused and the flag stays.
    expect((await post(await keyFingerprint(PK1))).status).toBe(409);
    expect((await keys(c.token)).keys.box!.changed).toBe(true);
    const ack = await post(await keyFingerprint(PK2));
    expect(ack.status).toBe(200);
    expect((await keys(c.token)).keys.box!.changed).toBe(false);
  });

  it("relays a sealed key intact, and it appears in no stored file, no log line and no answer", async () => {
    const logged: string[] = [];
    for (const k of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, k).mockImplementation((...a: unknown[]) => {
        logged.push(a.map(String).join(" "));
      });
    const c = mint("console");
    const m = await machine("box", { pubkey: PK1, commands: ["key.set"] });
    const pending = fetch(`${hub.url}/v1/machines/box/commands`, {
      method: "POST",
      headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "key.set", args: { slot: "anthropic" }, sealed: "SEALED-NEEDLE-123" }),
    });
    const end = Date.now() + 4000;
    while (!m.frames.some((f) => f.t === "cmd")) {
      if (Date.now() > end) throw new Error("no cmd");
      await sleep(15);
    }
    const cmd = m.frames.find((f) => f.t === "cmd") as { id: string; sealed?: string };
    expect(cmd.sealed).toBe("SEALED-NEEDLE-123");
    const id = cmd.id;
    m.ws.send(JSON.stringify({ t: "cmd.result", id, ok: true }));
    const answer = await pending;
    expect(await answer.text()).not.toContain("SEALED-NEEDLE-123");
    expect(logged.join("\n")).not.toContain("SEALED-NEEDLE-123");
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
    for (const f of walk(dir)) expect(readFileSync(f).includes("SEALED-NEEDLE-123"), f).toBe(false);
  });
});
