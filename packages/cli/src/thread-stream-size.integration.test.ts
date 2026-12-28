// wolfpack-test: no-cache
// no-cache: the spawned wolfd loads built dist that is not in this file's import graph, so a cached pass could be stale.
/**
 * A long thread stays live through the hub: a real hubd, a real workerd and a real wolfd (scripted model). No thread event may pass the hub's
 * limit for one unfinished stream block (1 MiB), however big the transcript. Needs the packages built (`tsc --build`).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubServer, createTokenStore } from "@wolfpack/hubd";
import { runWorkerd } from "@wolfpack/workerd";

const WOLFD = fileURLToPath(new URL("./__fixtures__/scripted-wolfd.mjs", import.meta.url));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const steps: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of steps.splice(0).reverse()) await step();
  vi.unstubAllEnvs();
}, 60_000);
const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 30_000, interval: 50 });

async function startStack() {
  const tmp = mkdtempSync(join(tmpdir(), "stream-size-e2e-"));
  steps.push(() => rmSync(tmp, { recursive: true, force: true }));
  vi.stubEnv("HOME", join(tmp, "home"));
  const hub = await createHubServer({ dataDir: join(tmp, "hub"), port: 0, authPollMs: 30, curator: { enabled: false } });
  steps.push(() => hub.close());
  const store = createTokenStore(join(tmp, "hub"));
  const owner = store.redeem(store.mintPairingCode({ kind: "console" }).code, "owner", "console");
  store.setOwner(owner.tokenId, true);
  const operator = { Authorization: `Bearer ${owner.token}` };
  const add = async (path: string, body: unknown) => {
    const tag = (await fetch(`${hub.url}/v1/pack`, { headers: operator })).headers.get("etag");
    const res = await fetch(`${hub.url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...operator, ...(tag ? { "If-Match": tag } : {}) },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${await res.text()}`);
  };
  await add("/v1/workspaces", { name: "wolfpack" });
  await add("/v1/machines", { name: "h-alpha" });
  await add("/v1/wolves", { name: "alpha", machine: "h-alpha", roles: { wolfpack: "contributor" } });
  const token = store.redeem(store.mintPairingCode({ scope: "machine:h-alpha" }).code, "h-alpha").token;
  const wolvesDir = join(tmp, "wolves");
  mkdirSync(join(wolvesDir, "alpha"), { recursive: true });
  writeFileSync(join(wolvesDir, "alpha", "wolf.yaml"), `name: alpha\nserve:\n  socket: ${join(tmp, "unused.sock")}\n`);
  const workerd = await runWorkerd({
    wolvesDir,
    port: 0,
    command: [process.execPath, WOLFD],
    env: { PATH: process.env.PATH, HOME: join(tmp, "machine-home"), WORK_ENDPOINT: hub.url, WORK_TOKEN: token },
    hub: { hubUrl: hub.url, token, hostId: "h-alpha" },
    configDir: join(tmp, "config"),
    kbMirrorDir: join(tmp, "kb-mirror"),
    kbOps: join(tmp, "librarian"),
    outboxDir: join(tmp, "outbox"),
    feed: false,
    usage: false,
    linkOptions: { baseMs: 20, capMs: 200 },
    log: () => {},
  });
  steps.push(() => workerd.close());

  const thread = `${hub.url}/v1/threads/alpha%2Fhome`;
  const detail = async (query = "") => (await (await fetch(`${thread}${query}`, { headers: operator })).json()) as any;
  await eventually(async () => expect((await detail()).wolf).toBe("alpha"));
  const submit = async (input: string, attachments?: Array<{ id: string }>) => {
    const res = await fetch(`${thread}/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...operator },
      body: JSON.stringify({ input, whenBusy: "reject", ...(attachments ? { attachments } : {}) }),
    });
    if (!res.ok) throw new Error(`submit: ${res.status} ${await res.text()}`);
  };
  const prompt = async (input: string, attachments?: Array<{ id: string }>) => {
    const before = (await detail()).lastEventId;
    await submit(input, attachments);
    await eventually(async () => {
      const d = await detail();
      expect(d.lastEventId).toBeGreaterThan(before);
      expect(d.busy).toBe(false);
    });
  };
  /** Follow the thread stream through the hub until it ends, or `until` holds. */
  const stream = async (cursor: string, until?: (events: any[]) => boolean, onOpen?: () => Promise<unknown>) => {
    const abort = new AbortController();
    const res = await fetch(`${thread}/stream?from=${cursor}`, { headers: operator, signal: abort.signal });
    expect(res.status).toBe(200);
    const events: any[] = [];
    let buf = "";
    let last = "";
    let opened = onOpen;
    const decoder = new TextDecoder();
    for await (const chunk of res.body!) {
      buf += decoder.decode(chunk, { stream: true });
      const blocks = buf.split("\n\n");
      buf = blocks.pop()!;
      for (const block of blocks) {
        const data = /^data: (.*)$/m.exec(block)?.[1];
        last = /^id: (.*)$/m.exec(block)?.[1] ?? last;
        if (data && data !== "[DONE]") events.push(JSON.parse(data));
      }
      if (opened) {
        const go = opened;
        opened = undefined;
        await go();
      }
      if (until?.(events)) break;
    }
    abort.abort();
    return { events, cursor: last };
  };
  const upload = async () => {
    const res = await fetch(`${thread}/attachments`, { method: "POST", headers: { "Content-Type": "image/png", ...operator }, body: PNG });
    return (await res.json()) as { id: string };
  };
  const image = async (id: string) => Buffer.from(await (await fetch(`${thread}/attachments/${id}`, { headers: operator })).arrayBuffer());
  return { detail, prompt, submit, stream, upload, image };
}

describe("thread stream size through the hub", () => {
  it("a long thread's snapshot arrives, older messages stay readable, images show, and the cursor resumes to live events", async () => {
    const s = await startStack();
    const picture = await s.upload();
    await s.prompt("first, with a picture", [{ id: picture.id }]);
    for (let i = 0; i < 5; i++) await s.prompt(`paste ${i} ${"x".repeat(300_000)}`);

    const first = await s.stream("0000:1"); // a cursor from another boot: the stream opens with a snapshot
    const snapshot = first.events[0];
    expect(snapshot?.message).toBeUndefined(); // the hub's own error event, when it refuses the stream
    expect(snapshot?.type).toBe("snapshot");
    const shown = snapshot.thread.messages;
    expect(snapshot.thread.hasMore).toBe(true);
    // Whole, not cut: the newest paste is all there.
    expect(shown.findLast((m: any) => m.role === "user").text).toBe(`paste 4 ${"x".repeat(300_000)}`);
    const older = await s.detail(`?limit=100&before=${snapshot.thread.cursor}`);
    const all = [...older.messages, ...shown];
    expect(all.filter((m: any) => m.role === "user")).toHaveLength(6);
    expect(all[0].attachments.map((a: any) => a.id)).toEqual([picture.id]);
    expect(await s.image(picture.id)).toEqual(PNG);

    // The snapshot's cursor resumes: the stream stays open and carries the next turn, with no second snapshot.
    const live = s.stream(first.cursor, (events) => events.some((e) => e.type === "turn-end"));
    await new Promise((r) => setTimeout(r, 500));
    await s.submit("after the resume");
    const { events } = await live;
    expect(events.map((e) => e.type)).not.toContain("snapshot");
    expect(events.find((e) => e.type === "message")?.message.text).toBe("after the resume");
  }, 120_000);

  it("one message over the limit arrives shortened on a stream that stays open", async () => {
    const s = await startStack();
    await s.prompt("hello");
    const at = await s.stream("0000:1");
    const live = s.stream(at.cursor, (events) => events.some((e) => e.type === "turn-end"));
    await new Promise((r) => setTimeout(r, 500));
    await s.submit(`huge ${"y".repeat(1_300_000)}`);
    const { events } = await live;
    const message = events.find((e) => e.type === "message");
    expect(message.message.text.startsWith("huge yyy")).toBe(true);
    expect(events.at(-1).type).toBe("turn-end");
  }, 120_000);
});
