/** message_wolf: the home thread drafts a message to another wolf, the owner's row waits for Send or decline on the hub. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "../testing/scripted-model.js";
import { askCall } from "../testing/test-ask-call.js";
import { startTestWolf, type TestWolf } from "../testing/test-wolf.js";

const wolves: TestWolf[] = [];
const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const w of wolves.splice(0)) await w.stop();
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The hub: takes messages for alpha, refuses any other wolf. `beforeReply` runs between taking a message and answering. */
async function fakeHub(beforeReply?: () => Promise<unknown>) {
  const calls: { path: string; body: unknown }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", async () => {
      const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      if (req.method !== "POST") return json(404, { error: { code: "not_found", message: "no", requestId: "r" } });
      const body = raw ? (JSON.parse(raw) as { to?: string; text?: string }) : {};
      calls.push({ path: req.url!, body });
      const message = { id: "msg-1", from: "beta", to: "alpha", text: "x", createdAt: "2026-01-01T00:00:00Z", status: "pending" };
      if (req.url === "/v1/wolves/beta/messages") {
        if (body.to !== "alpha") return json(404, { error: { code: "not_found", message: `unknown wolf ${body.to}`, requestId: "r" } });
        await beforeReply?.();
        return json(201, { message: { ...message, text: body.text } });
      }
      if (req.url === "/v1/messages/msg-1/promote")
        return json(200, {
          message: { ...message, status: "promoted", requestId: "req-1" },
          request: {
            id: "req-1",
            kind: "message",
            messageId: "msg-1",
            from: "beta",
            to: "alpha",
            text: "x",
            requestedBy: { wolf: "beta" },
            requestedAt: "2026-01-01T00:00:00Z",
            preview: null,
            target: null,
            status: "pending",
          },
        });
      return json(404, { error: { code: "not_found", message: "no", requestId: "r" } });
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

const call = (args: Record<string, string>) => fauxAssistantMessage([fauxToolCall("message_wolf", args)], { stopReason: "toolUse" });
const DRAFT = call({ to: "alpha", text: "the build is green" });

async function start(script: FauxResponseStep[], endpoint: string, root?: string) {
  const tw = await startTestWolf({ script, name: "beta", env: { WORK_ENDPOINT: endpoint, WORK_TOKEN: "t" }, ...(root ? { root } : {}) });
  wolves.push(tw);
  return tw;
}
const rows = async (tw: TestWolf, thread = tw.home) => (await tw.client.getThread(thread)).pendingCards ?? [];
const texts = async (tw: TestWolf, role = "user") => (await tw.client.getThread(tw.home)).messages.filter((m) => m.role === role).map((m) => m.text);
const transcript = async (tw: TestWolf, thread = tw.home) => JSON.stringify((await tw.client.getThread(thread)).messages);
const decided = (tw: TestWolf, body: unknown) =>
  fetch(`${tw.url}/v1/wolves/beta/messages/decided`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
/** The home thread has drafted its message and the turn has ended. */
async function drafted(more: FauxResponseStep[] = [], root?: string) {
  const hub = await fakeHub();
  const tw = await start([DRAFT, fauxAssistantMessage("it waits for you"), ...more], hub.url, root);
  await tw.submit("tell @alpha the build is green");
  return { tw, hub };
}

describe("message_wolf", () => {
  it("posts to the hub as the home thread, raises a row with the whole text and lets the turn end", async () => {
    const { tw, hub } = await drafted();
    expect(hub.calls.filter((c) => c.path.includes("messages"))).toEqual([
      { path: "/v1/wolves/beta/messages", body: { to: "alpha", text: "the build is green", thread: "beta/home" } },
    ]);
    const [row, ...others] = await rows(tw);
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      callId: "wolf-message-msg-1",
      threadId: "beta/home",
      card: { tool: "message_wolf", meta: { row: "message", messageId: "msg-1", from: "beta", to: "alpha", text: "the build is green" } },
    });
    expect((await tw.client.getThread(tw.home)).busy).toBe(false);
    expect(await texts(tw, "assistant")).toContain("it waits for you");
  }, 30_000);

  it("reports a refusal or an unreachable hub as a tool error and leaves no row", async () => {
    const hub = await fakeHub();
    const refused = await start([call({ to: "gamma", text: "hi" }), fauxAssistantMessage("ok")], hub.url);
    await refused.submit("go");
    expect(await transcript(refused)).toContain("Not sent: unknown wolf gamma");
    expect(await rows(refused)).toEqual([]);
    const offline = await start([DRAFT, fauxAssistantMessage("ok")], "http://127.0.0.1:1");
    await offline.submit("go");
    expect(await transcript(offline)).toContain("Not sent: the hub could not be reached");
    expect(await rows(offline)).toEqual([]);
  }, 30_000);

  it("says the hub may have the message when it gave no answer, and that calling again is safe", async () => {
    const offline = await start([DRAFT, fauxAssistantMessage("ok")], "http://127.0.0.1:1");
    await offline.submit("go");
    expect(await transcript(offline)).toContain("The hub may have received it; calling message_wolf again with the same text is safe");
  }, 30_000);

  it("raises one row when the same message is drafted again", async () => {
    const { tw } = await drafted([DRAFT, fauxAssistantMessage("still waiting")]);
    await tw.submit("again");
    expect(await rows(tw)).toHaveLength(1);
    await decided(tw, { id: "msg-1", decision: "sent" });
    await vi.waitFor(async () => expect(await rows(tw)).toEqual([]), { timeout: 10_000 });
  }, 30_000);

  it("does not say it waits for the owner when the decision came before the hub's answer", async () => {
    let tw: TestWolf | undefined;
    const hub = await fakeHub(() => decided(tw!, { id: "msg-1", decision: "sent" }));
    tw = await start([DRAFT, fauxAssistantMessage("ok")], hub.url);
    await tw.submit("go");
    const said = await transcript(tw);
    expect(said).toContain("Message msg-1 to alpha was already sent by the owner");
    expect(said).not.toContain("waits for the owner");
    expect(await rows(tw)).toEqual([]);
  }, 30_000);

  it("tells the home thread of a decline once when wolfd restarts before the notice was read", async () => {
    const root = mkdtempSync(join(tmpdir(), "wolf-rows-"));
    dirs.push(root);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { tw, hub } = await drafted(
      [
        async (_c, o) => {
          await Promise.race([gate, new Promise<void>((r) => o?.signal?.addEventListener("abort", () => r(), { once: true }))]);
          return fauxAssistantMessage("busy done");
        },
      ],
      root,
    );
    await tw.client.submit(tw.home, "work", { whenBusy: "reject" });
    await decided(tw, { id: "msg-1", decision: "declined" });
    await tw.stop();
    wolves.splice(0);
    release();
    const again = await start([fauxAssistantMessage("one"), fauxAssistantMessage("two"), fauxAssistantMessage("three")], hub.url, root);
    await decided(again, { id: "msg-1", decision: "declined" });
    const notices = async () => (await texts(again)).filter((t) => t.includes("declined your message"));
    await vi.waitFor(async () => expect(await notices()).toHaveLength(1), { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 500));
    expect(await notices()).toHaveLength(1);
    expect(await rows(again)).toEqual([]);
  }, 40_000);

  it("still sends the notice when other messages only quote its marker or only open like it", async () => {
    const { tw } = await drafted([fauxAssistantMessage("one"), fauxAssistantMessage("two"), fauxAssistantMessage("three")]);
    const quoted = "The log ends with [wolf-declined id=msg-1]";
    const opening = "The owner declined your message, or so I heard";
    for (const text of [quoted, opening]) {
      await tw.client.submit(tw.home, text, { whenBusy: "reject" });
      for await (const _ of tw.client.watchTurn(tw.home));
    }
    await decided(tw, { id: "msg-1", decision: "declined" });
    await vi.waitFor(async () => expect((await texts(tw)).filter((t) => t.includes("It was not delivered."))).toHaveLength(1), { timeout: 10_000 });
  }, 30_000);

  it("does not repeat a decline notice when wolfd crashed after telling the thread and before recording it", async () => {
    const root = mkdtempSync(join(tmpdir(), "wolf-rows-"));
    dirs.push(root);
    const { tw, hub } = await drafted([fauxAssistantMessage("understood")], root);
    const file = join(tw.wolf.config.den, "wolf-message-rows.json");
    await decided(tw, { id: "msg-1", decision: "declined" });
    const notices = async (w: TestWolf) => (await texts(w)).filter((t) => t.includes("declined your message"));
    await vi.waitFor(async () => expect(await notices(tw)).toHaveLength(1), { timeout: 10_000 });
    await tw.stop();
    wolves.splice(0);
    // The crash: the row is still on file as declined.
    writeFileSync(file, JSON.stringify({ rows: [{ id: "msg-1", to: "alpha", text: "the build is green", declined: {} }] }));
    const again = await start([fauxAssistantMessage("again")], hub.url, root);
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, "utf8")).rows).toEqual([]), { timeout: 10_000 });
    await new Promise((r) => setTimeout(r, 300));
    expect(await notices(again)).toHaveLength(1);
  }, 40_000);

  it("holds one copy of a decline notice behind an open card when wolfd crashed before recording it", async () => {
    const root = mkdtempSync(join(tmpdir(), "wolf-rows-"));
    dirs.push(root);
    const { tw, hub } = await drafted([fauxAssistantMessage([askCall({ question: "which?" })], { stopReason: "toolUse" })], root);
    await tw.client.submit(tw.home, "ask me", { whenBusy: "reject" });
    await vi.waitFor(async () => expect(await rows(tw)).toHaveLength(2), { timeout: 10_000 });
    const held = () => JSON.parse(readFileSync(join(tw.wolf.config.den, "held", "beta%2Fhome.json"), "utf8")) as unknown[];
    const file = join(tw.wolf.config.den, "wolf-message-rows.json");
    await decided(tw, { id: "msg-1", decision: "declined" });
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, "utf8")).rows).toEqual([]), { timeout: 10_000 });
    await tw.stop();
    wolves.splice(0);
    writeFileSync(file, JSON.stringify({ rows: [{ id: "msg-1", to: "alpha", text: "the build is green", declined: {} }] }));
    await start([], hub.url, root);
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, "utf8")).rows).toEqual([]), { timeout: 10_000 });
    expect(held()).toHaveLength(1);
  }, 40_000);

  it("is refused to a feature thread", async () => {
    const hub = await fakeHub();
    const tw = await start([DRAFT, fauxAssistantMessage("ok")], hub.url);
    const feature = await tw.client.createThread!("beta", { kind: "feature", workItemId: "work-wolfpack-feat0001" });
    await tw.client.submit(feature.id, "go", { whenBusy: "reject" });
    await vi.waitFor(async () => expect(await transcript(tw, feature.id)).toContain("message_wolf works from the home thread only"), { timeout: 10_000 });
    expect(hub.calls.filter((c) => c.path.includes("messages"))).toEqual([]);
    expect(await rows(tw, feature.id)).toEqual([]);
  }, 30_000);

  it("keeps the row through an owner message and a restart, and wolfd cannot send or decline it", async () => {
    const root = mkdtempSync(join(tmpdir(), "wolf-rows-"));
    dirs.push(root);
    const { tw, hub } = await drafted([fauxAssistantMessage("noted")], root);
    await tw.submit("something else");
    expect((await rows(tw)).map((r) => r.callId)).toEqual(["wolf-message-msg-1"]);
    const [before] = await rows(tw);
    await tw.stop();
    wolves.splice(0);
    await new Promise((r) => setTimeout(r, 20));
    const again = await start([], hub.url, root);
    expect((await rows(again)).map((r) => [r.callId, r.raisedAt])).toEqual([["wolf-message-msg-1", before!.raisedAt]]);
    const path = { id: again.home, callId: "wolf-message-msg-1" };
    await expect(again.client.v1.threads.answerCard({ path, body: { answers: { confirm: { value: true } } } })).rejects.toThrow(/your sign-in/);
    await expect(again.client.v1.threads.skipCard({ path })).rejects.toThrow(/your sign-in/);
    expect(await rows(again)).toHaveLength(1);
    expect(hub.calls.map((c) => c.path).filter((p) => p.includes("messages"))).toEqual(["/v1/wolves/beta/messages"]);
  }, 30_000);

  it("clears the row when the owner sends it, without telling the thread anything", async () => {
    const { tw } = await drafted();
    expect(await rows(tw)).toHaveLength(1);
    await decided(tw, { id: "msg-1", decision: "sent" });
    await vi.waitFor(async () => expect(await rows(tw)).toEqual([]), { timeout: 10_000 });
    expect(await texts(tw)).toEqual(["tell @alpha the build is green"]);
  }, 30_000);

  it("on a decline clears the row and tells the home thread why, after its running turn", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: string[] = [];
    const { tw } = await drafted([
      async (c) => {
        await gate;
        seen.push(JSON.stringify(c.messages));
        return fauxAssistantMessage("busy done");
      },
      (c) => {
        seen.push(JSON.stringify(c.messages));
        return fauxAssistantMessage("understood");
      },
    ]);
    await tw.client.submit(tw.home, "work", { whenBusy: "reject" });
    await decided(tw, { id: "msg-1", decision: "declined", reason: "not now" });
    await vi.waitFor(async () => expect(await rows(tw)).toEqual([]), { timeout: 10_000 });
    release();
    await vi.waitFor(() => expect(seen).toHaveLength(2), { timeout: 10_000 });
    expect(seen[0]).not.toContain("declined your message");
    expect(seen[1]).toContain("The owner declined your message to wolf alpha (msg-1). It was not delivered. Reason: not now");
  }, 30_000);

  it("promotes an unanswered row into a Needs you request, keeping the row until that is answered", async () => {
    const { tw, hub } = await drafted([call({ promote: "msg-1" }), fauxAssistantMessage("asked")]);
    await tw.submit("ask me properly");
    expect(hub.calls.filter((c) => c.path.includes("messages")).at(-1)?.path).toBe("/v1/messages/msg-1/promote");
    expect(await transcript(tw)).toContain("Needs you");
    expect(await rows(tw)).toHaveLength(1);
    await decided(tw, { id: "msg-1", decision: "sent" });
    await vi.waitFor(async () => expect(await rows(tw)).toEqual([]), { timeout: 10_000 });
  }, 30_000);

  it("keeps a row raised after a fresh start over a restart, and its decline notice carries the text to the model", async () => {
    const root = mkdtempSync(join(tmpdir(), "message-rows-"));
    dirs.push(root);
    const seen: string[] = [];
    const answer: FauxResponseStep = (context) => (seen.push(JSON.stringify(context.messages.at(-1))), fauxAssistantMessage("ok"));
    const hub = await fakeHub();
    const tw = await start([answer, DRAFT, answer], hub.url, root);
    await tw.submit("hello");
    await tw.client.v1.threads.freshStart({ path: { id: tw.home }, body: { handoff: "THE-PAGE", requestId: "r1" } });
    await tw.submit("tell @alpha the build is green");
    expect((await tw.client.getThread(tw.home)).status).toBe("needs-you");
    await tw.stop();
    wolves.splice(0);
    const again = await start([answer], hub.url, root);
    expect(await rows(again)).toMatchObject([{ callId: "wolf-message-msg-1" }]);
    await decided(again, { id: "msg-1", decision: "declined" });
    await vi.waitFor(() => expect(seen.at(-1)).toContain("It was not delivered."), { timeout: 10_000 });
    expect(seen.at(-1)).toContain("the build is green");
  }, 40_000);
});
