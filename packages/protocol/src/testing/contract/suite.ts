import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_NAME_HEADER,
  V1_ERROR_STATUS,
  V1ErrorEnvelopeSchema,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SSE_DONE,
  parseThreadEvent,
  type V1ErrorCode,
  type ThreadEvent,
} from "../../index.js";
import { v1Path, v1Schema } from "./v1-schema.js";
import type { z } from "zod";

export interface ContractOptions {
  /** Wolf to run against. Default: the first wolf the server lists. */
  wolf?: string;
  /** Max ms to wait for a scripted turn to finish. Default 10000. */
  turnTimeoutMs?: number;
  /** Servers that can graduate a feature: closes the feature thread of this work item (enables the thread_closed test). */
  closeFeatureThread?: (workItemId: string) => Promise<void> | void;
  /**
   * False for servers that are not a wolf host (hubd): skips every group that needs a wolf runtime (wolves, threads, turns,
   * memory, KB, ...) and keeps the transport-level checks (unknown routes, protocol version). Default true.
   */
  wolfRuntime?: boolean;
  /** Servers that can raise a pending card on a thread (a test seam): returns its call id. Enables the answer/skip success checks. */
  raiseCard?: (threadId: string) => Promise<string> | string;
  /** Extra headers sent on every request (e.g. an extra client header). */
  headers?: Record<string, string>;
}

interface Frame {
  id?: number;
  data: string;
}
interface StreamResult {
  status: number;
  frames: Frame[];
  events: ThreadEvent[];
  /** True when the stream ended with the [DONE] terminator. */
  done: boolean;
}

/**
 * Run the /v1 contract against any running server. `baseUrl` is a thunk so
 * the server can be started in a beforeAll.
 */
export function runContractSuite(baseUrl: () => string, options: ContractOptions = {}): void {
  const timeout = options.turnTimeoutMs ?? 10_000;

  const wolfRuntime = options.wolfRuntime !== false;
  const itW = wolfRuntime ? it : it.skip;
  const call = (path: string, init: RequestInit = {}) =>
    fetch(
      baseUrl() + path,
      options.headers
        ? {
            ...init,
            headers: {
              ...options.headers,
              ...(init.headers as Record<string, string> | undefined),
            },
          }
        : init,
    );
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    call(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  async function expectJson<S extends z.ZodType>(res: Response, schema: S, status: readonly number[] = [200]): Promise<z.infer<S>> {
    const body = await res.json();
    expect(status, JSON.stringify(body)).toContain(res.status);
    return schema.parse(body);
  }

  /** The code of an error answer: always the v1 envelope. */
  async function errCode(p: Promise<unknown>): Promise<string> {
    return V1ErrorEnvelopeSchema.parse(await p).error.code;
  }

  async function expectError(res: Response, code: V1ErrorCode): Promise<void> {
    expect(res.status).toBe(V1_ERROR_STATUS[code]);
    expect(await errCode(res.json())).toBe(code);
  }

  async function readStream(path: string, headers: Record<string, string> = {}, stopAfter?: number, idleMs?: number): Promise<StreamResult> {
    const res = await call(path, { headers });
    if (res.status !== 200) return { status: res.status, frames: [], events: [], done: false };
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    const frames: Frame[] = [];
    const events: ThreadEvent[] = [];
    let buf = "";
    let done = false;
    outer: for (;;) {
      // idleMs: a stream may be held open for the next turn; give up after this long with no bytes and close the client.
      const next = await (idleMs === undefined ? reader.read() : Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), idleMs))]));
      if (next === null) break;
      const { value, done: end } = next;
      if (end) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const frame: Frame = { data: "" };
        for (const line of block.split("\n")) {
          if (line.startsWith("id: ")) frame.id = Number(line.slice(4).split(":").pop()); // wolfd ids are `<boot>:<seq>`, the stub's a bare seq: the seq is what the suite compares
          else if (line.startsWith("data: ")) frame.data += line.slice(6);
        }
        frames.push(frame);
        if (frame.data === SSE_DONE) {
          done = true;
          break outer;
        }
        const parsed = parseThreadEvent(JSON.parse(frame.data));
        expect(parsed.kind).toBe("event");
        if (parsed.kind === "event") {
          expect(frame.id).toBe(parsed.event.id);
          events.push(parsed.event);
        }
        if (stopAfter !== undefined && events.length >= stopAfter) break outer;
      }
    }
    await reader.cancel().catch(() => {});
    return { status: res.status, frames, events, done };
  }

  const getThread = async (id: string) => expectJson(await call(v1Path("GET /v1/threads/:id", { id })), v1Schema("GET", "/v1/threads/:id"));
  const submit = (id: string, input: string, whenBusy?: string) =>
    post(v1Path("POST /v1/threads/:id/submit", { id }), whenBusy === undefined ? { input } : { input, whenBusy });
  const streamPath = (id: string) => v1Path("GET /v1/threads/:id/stream", { id });

  async function waitIdle(id: string): Promise<void> {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (!(await getThread(id)).busy) return;
      if (Date.now() > deadline) throw new Error(`thread ${id} never went idle`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  /** Submit on an idle thread and read its stream to the end. */
  async function runTurn(id: string, input = "hi"): Promise<ThreadEvent[]> {
    await waitIdle(id);
    // The v1 submit body repeats the path's thread id.
    const ack = await expectJson(
      await post(v1Path("POST /v1/threads/:id/submit", { id }), {
        threadId: id,
        input,
        whenBusy: "reject",
      }),
      v1Schema("POST", "/v1/threads/:id/submit"),
    );
    expect(ack.disposition).toBe("started");
    const s = await readStream(streamPath(id));
    expect(s.done).toBe(true);
    return s.events;
  }

  describe("/v1 contract", () => {
    let wolf = "";
    let threadId = "";

    it("GET /healthz answers the v1 health body", async () => {
      const body = await expectJson(await call("/healthz"), v1Schema("GET", "/healthz"));
      expect(body.ok).toBe(true);
    });

    itW("GET /v1/wolves lists wolves", async () => {
      const body = await expectJson(await call(v1Path("GET /v1/wolves")), v1Schema("GET", "/v1/wolves"));
      expect(body.items.length).toBeGreaterThan(0);
      wolf = options.wolf ?? body.items[0].name;
      expect(body.items.some((w: any) => w.name === wolf)).toBe(true);
    });

    itW("POST threads creates the home thread idempotently", async () => {
      const path = v1Path("POST /v1/threads") + "?wolf=" + encodeURIComponent(wolf);
      const first = await expectJson(await post(path, { kind: "home" }), v1Schema("POST", "/v1/threads"), [200, 201]);
      expect(first.kind).toBe("home");
      expect(first.wolf).toBe(wolf);
      const second = await expectJson(await post(path, { kind: "home" }), v1Schema("POST", "/v1/threads"), [200]);
      expect(second).toEqual(first);
      // The v1 body names the wolf (the query is the fallback).
      const byBody = await expectJson(await post(v1Path("POST /v1/threads"), { kind: "home", wolf }), v1Schema("POST", "/v1/threads"), [200]);
      expect(byBody).toEqual(first);
      await expectError(
        await post(v1Path("POST /v1/threads"), {
          kind: "home",
          wolf: "no-such-wolf",
        }),
        "not_found",
      );
      threadId = first.id;
      const list = await expectJson(await call(v1Path("GET /v1/threads") + "?wolf=" + encodeURIComponent(wolf)), v1Schema("GET", "/v1/threads"));
      expect(list.items.filter((t: any) => t.kind === "home")).toHaveLength(1);
      expect(list.items.map((t: any) => t.id)).toContain(threadId);
    });

    itW("POST threads {feature, workItemId} opens a feature thread, idempotently, listed beside home", async () => {
      const path = v1Path("POST /v1/threads") + "?wolf=" + encodeURIComponent(wolf);
      const first = await expectJson(
        await post(path, {
          kind: "feature",
          workItemId: "work-contract-feat1",
        }),
        v1Schema("POST", "/v1/threads"),
        [201],
      );
      expect(first.kind).toBe("feature");
      expect(first.boundWorkItem).toBe("work-contract-feat1");
      expect(first.id).not.toBe(threadId);
      const again = await expectJson(
        await post(path, {
          kind: "feature",
          workItemId: "work-contract-feat1",
        }),
        v1Schema("POST", "/v1/threads"),
        [200],
      );
      expect(again.id).toBe(first.id);
      const other = await expectJson(
        await post(path, {
          kind: "feature",
          workItemId: "work-contract-feat2",
        }),
        v1Schema("POST", "/v1/threads"),
        [201],
      );
      expect(other.id).not.toBe(first.id);
      const list = await expectJson(await call(v1Path("GET /v1/threads") + "?wolf=" + encodeURIComponent(wolf)), v1Schema("GET", "/v1/threads"));
      expect(list.items.filter((t: any) => t.kind === "home")).toHaveLength(1);
      expect(
        list.items
          .filter((t: any) => t.kind === "feature")
          .map((t: any) => t.id)
          .sort(),
      ).toEqual([first.id, other.id].sort());
      expect((await getThread(first.id)).kind).toBe("feature");
    });

    itW("a feature thread runs turns on its own, apart from home", async () => {
      const f = await expectJson(
        await post(v1Path("POST /v1/threads") + "?wolf=" + encodeURIComponent(wolf), { kind: "feature", workItemId: "work-contract-feat1" }),
        v1Schema("POST", "/v1/threads"),
        [200],
      );
      const events = await runTurn(f.id, "from the feature");
      expect(events.every((e) => e.threadId === f.id)).toBe(true);
      expect(events.at(-1)?.type).toBe("turn-end");
      const detail = await getThread(f.id);
      expect(detail.messages.some((m: any) => m.role === "user" && m.text.includes("from the feature"))).toBe(true);
      expect((await getThread(threadId)).messages.some((m: any) => m.text.includes("from the feature"))).toBe(false);
    });

    it.runIf(wolfRuntime && !!options.closeFeatureThread)("a closed feature thread stays readable and refuses sends with 409 thread_closed", async () => {
      const f = await expectJson(
        await post(v1Path("POST /v1/threads") + "?wolf=" + encodeURIComponent(wolf), { kind: "feature", workItemId: "work-contract-closed" }),
        v1Schema("POST", "/v1/threads"),
        [200, 201],
      );
      await options.closeFeatureThread!("work-contract-closed");
      const detail = await getThread(f.id);
      expect(detail.closed).toBe(true);
      expect(detail.closedReason).toContain("graduated");
      const res = await post(v1Path("POST /v1/threads/:id/submit", { id: f.id }), { input: "more", whenBusy: "reject" });
      await expectError(res, "thread_closed");
    });

    itW("create rejects bad bodies, a feature without a work item, subagents and unknown wolves", async () => {
      await expectError(await post(v1Path("POST /v1/threads") + "?wolf=" + encodeURIComponent(wolf), { kind: "feature" }), "invalid_request");
      await expectError(await post(v1Path("POST /v1/threads") + "?wolf=" + encodeURIComponent(wolf), { kind: "subagent", workItemId: "w" }), "invalid_request");
      await expectError(await post(v1Path("POST /v1/threads") + "?wolf=" + encodeURIComponent(wolf), "not json"), "invalid_request");
      await expectError(await post(v1Path("POST /v1/threads") + "?wolf=" + encodeURIComponent("no-such-wolf"), { kind: "home" }), "not_found");
      await expectError(await call(v1Path("GET /v1/threads") + "?wolf=" + encodeURIComponent("no-such-wolf")), "not_found");
    });

    itW("the old /v1/wolves/:name/threads routes are gone: 404 not_found", async () => {
      await expectError(await call(`/v1/wolves/${encodeURIComponent(wolf)}/threads`), "not_found");
      await expectError(
        await post(`/v1/wolves/${encodeURIComponent(wolf)}/threads`, {
          kind: "home",
        }),
        "not_found",
      );
    });

    itW("archive: an unknown thread is not_found; an archived thread leaves the default list, shows with ?archived=1 flagged, and still reads", async () => {
      await expectError(await post(v1Path("POST /v1/threads/:id/archive", { id: "nope/nope" }), {}), "not_found");
      const feat = await expectJson(
        await post(v1Path("POST /v1/threads") + "?wolf=" + encodeURIComponent(wolf), { kind: "feature", workItemId: "work-contract-feat3" }),
        v1Schema("POST", "/v1/threads"),
        [200, 201],
      );
      const ok = await expectJson(await post(v1Path("POST /v1/threads/:id/archive", { id: feat.id }), {}), v1Schema("POST", "/v1/threads/:id/archive"));
      expect(ok).toEqual({ archived: true });
      const wolfQ = "?wolf=" + encodeURIComponent(wolf);
      const plain = await expectJson(await call(v1Path("GET /v1/threads") + wolfQ), v1Schema("GET", "/v1/threads"));
      expect(plain.items.map((t: any) => t.id)).not.toContain(feat.id);
      const withArchived = await expectJson(await call(v1Path("GET /v1/threads") + wolfQ + "&archived=1"), v1Schema("GET", "/v1/threads"));
      expect(withArchived.items.find((t: any) => t.id === feat.id)?.archived).toBe(true);
      await expectJson(await call(v1Path("GET /v1/threads/:id", { id: feat.id })), v1Schema("GET", "/v1/threads/:id"));
    });

    itW("session sizes: one bucket each for home, feature and subagent; an unknown wolf is not_found", async () => {
      await expectJson(await call(v1Path("GET /v1/wolves/:name/session-sizes", { name: wolf })), v1Schema("GET", "/v1/wolves/:name/session-sizes"));
      await expectError(
        await call(
          v1Path("GET /v1/wolves/:name/session-sizes", {
            name: "no-such-wolf",
          }),
        ),
        "not_found",
      );
    });

    itW("children and ledger: a thread with no subagents lists none; a non-subagent has no ledger; unknown threads are not_found", async () => {
      const kids = await expectJson(await call(v1Path("GET /v1/threads/:id/children", { id: threadId })), v1Schema("GET", "/v1/threads/:id/children"));
      expect(kids.items).toEqual([]);
      await expectError(await call(v1Path("GET /v1/threads/:id/ledger", { id: threadId })), "not_found");
      await expectError(await call(v1Path("GET /v1/threads/:id/children", { id: "nope/nope" })), "not_found");
      await expectError(await call(v1Path("GET /v1/threads/:id/ledger", { id: "nope/nope" })), "not_found");
    });

    // ---- header git tree ----
    itW("workspace status: a thread without a git workspace is not_found, one with it matches the schema; unknown threads are not_found", async () => {
      const r = await call(v1Path("GET /v1/threads/:id/workspace/status", { id: threadId }));
      if (r.status === 200) await expectJson(r, v1Schema("GET", "/v1/threads/:id/workspace/status"));
      else await expectError(r, "not_found");
      await expectError(await call(v1Path("GET /v1/threads/:id/workspace/status", { id: "nope/nope" })), "not_found");
    });
    // ---- /header git tree ----

    itW("GET thread returns ThreadDetail; unknown thread is a not_found envelope", async () => {
      const t = await getThread(threadId);
      expect(t.id).toBe(threadId);
      await expectError(await call(v1Path("GET /v1/threads/:id", { id: "nope/nope" })), "not_found");
      await expectError(await call(streamPath("nope/nope")), "not_found");
      await expectError(await submit("nope/nope", "x", "reject"), "not_found");
      await expectError(await post(v1Path("POST /v1/threads/:id/abort", { id: "nope/nope" }), {}), "not_found");
    });

    itW("GET thread pages: no limit = all; limit = newest page with hasMore/cursor; before = the older page", async () => {
      const all = await getThread(threadId);
      expect(all.hasMore).toBeUndefined();
      if (all.messages.length < 2) return;
      const limit = 1;
      const newest = expectJson(await call(`${v1Path("GET /v1/threads/:id", { id: threadId })}?limit=${limit}`), v1Schema("GET", "/v1/threads/:id"));
      const page = await newest;
      expect(page.messages.map((m: any) => m.id)).toEqual(all.messages.slice(-limit).map((m: any) => m.id));
      expect(page.hasMore).toBe(all.messages.length > limit);
      expect(page.cursor).toBe(page.messages[0]!.id);
      const older = await expectJson(
        await call(`${v1Path("GET /v1/threads/:id", { id: threadId })}?limit=${limit}&before=${encodeURIComponent(page.cursor!)}`),
        v1Schema("GET", "/v1/threads/:id"),
      );
      expect(older.messages.map((m: any) => m.id)).toEqual(all.messages.slice(-limit - 1, -1).map((m: any) => m.id));
      await expectError(await call(`${v1Path("GET /v1/threads/:id", { id: threadId })}?limit=0`), "invalid_request");
    });

    it("unknown routes are not_found envelopes", async () => {
      await expectError(await call("/v1/nothing"), "not_found");
    });

    itW("submit validates its body; whenBusy is required", async () => {
      await waitIdle(threadId);
      await expectError(await submit(threadId, "hi"), "invalid_request");
      await expectError(await submit(threadId, "hi", "bogus"), "invalid_request");
      await expectError(await post(v1Path("POST /v1/threads/:id/submit", { id: threadId }), "not json"), "invalid_request");
      await expectError(
        await post(v1Path("POST /v1/threads/:id/submit", { id: threadId }), {
          whenBusy: "reject",
        }),
        "invalid_request",
      );
      expect((await getThread(threadId)).busy).toBe(false);
    });

    (wolfRuntime ? describe : describe.skip)("attachments", () => {
      const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      const upload = (id: string, type: string | undefined, body: Uint8Array | string, name?: string) =>
        call(v1Path("POST /v1/threads/:id/attachments", { id }), {
          method: "POST",
          headers: {
            ...(type ? { "Content-Type": type } : {}),
            ...(name ? { [ATTACHMENT_NAME_HEADER]: encodeURIComponent(name) } : {}),
          },
          body: body as BodyInit,
        });
      const send = (refs: unknown, input = "look") =>
        post(v1Path("POST /v1/threads/:id/submit", { id: threadId }), {
          input,
          whenBusy: "reject",
          attachments: refs,
        });

      it("uploads an image, then submits with its ref (image-only input allowed)", async () => {
        await waitIdle(threadId);
        const att = await expectJson(await upload(threadId, "image/png", PNG, "shot.png"), v1Schema("POST", "/v1/threads/:id/attachments"), [201]);
        expect(att).toMatchObject({
          mimeType: "image/png",
          size: PNG.length,
          name: "shot.png",
        });
        await expectJson(await send([{ id: att.id }], ""), v1Schema("POST", "/v1/threads/:id/submit"));
        expect((await readStream(streamPath(threadId))).done).toBe(true);
        await waitIdle(threadId);
      });

      it("serves an upload's bytes back (stored mime, nosniff) and lists it on the user message", async () => {
        await waitIdle(threadId);
        const att = await expectJson(await upload(threadId, "image/png", PNG, "again.png"), v1Schema("POST", "/v1/threads/:id/attachments"), [201]);
        const got = await call(
          v1Path("GET /v1/threads/:id/attachments/:attachmentId", {
            id: threadId,
            attachmentId: att.id,
          }),
        );
        expect(got.status).toBe(200);
        expect(got.headers.get("content-type")).toBe("image/png");
        expect(got.headers.get("x-content-type-options")).toBe("nosniff");
        expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG);
        await expectJson(await send([{ id: att.id }], "with pic"), v1Schema("POST", "/v1/threads/:id/submit"));
        await readStream(streamPath(threadId));
        await waitIdle(threadId);
        const msg = (await getThread(threadId)).messages.find((m: any) => m.role === "user" && m.attachments?.some((a: any) => a.id === att.id));
        expect(msg?.attachments?.[0]).toMatchObject({
          id: att.id,
          mimeType: "image/png",
          size: PNG.length,
        });
      });

      it("refuses an unknown, malformed or traversal attachment id, and an unknown thread, as not_found", async () => {
        await waitIdle(threadId);
        for (const attachmentId of ["nope", "../../etc/passwd", "..\\..\\x", "%2e%2e", "00000000-0000-0000-0000-000000000000"]) {
          await expectError(
            await call(
              v1Path("GET /v1/threads/:id/attachments/:attachmentId", {
                id: threadId,
                attachmentId,
              }),
            ),
            "not_found",
          );
        }
        await expectError(
          await call(
            v1Path("GET /v1/threads/:id/attachments/:attachmentId", {
              id: "nope/nope",
              attachmentId: "x",
            }),
          ),
          "not_found",
        );
      });

      it("refuses non-images, a missing content type, unknown refs and too many refs", async () => {
        await waitIdle(threadId);
        await expectError(await upload(threadId, "text/plain", "hi"), "invalid_request");
        await expectError(await upload(threadId, undefined, PNG), "invalid_request");
        await expectError(await send([{ id: "nope" }]), "invalid_request");
        await expectError(await send(Array.from({ length: 9 }, (_, i) => ({ id: `a${i}` }))), "invalid_request");
        await expectError(await upload("nope/nope", "image/png", PNG), "not_found");
        expect((await getThread(threadId)).busy).toBe(false);
      });
    });

    itW("a turn streams monotonic server-minted ids, ends at turn-end with [DONE]", async () => {
      await waitIdle(threadId);
      const before = (await getThread(threadId)).lastEventId;
      const events = await runTurn(threadId, "hello");
      // the stored user message may stream first as a `message` event; the turn proper starts at turn-start
      expect(events.find((e) => e.type !== "message")?.type).toBe("turn-start");
      expect(events.at(-1)?.type).toBe("turn-end");
      expect(events.at(-1)).toMatchObject({ reason: "complete" });
      const types = new Set(events.map((e) => e.type));
      expect(types.has("text-delta")).toBe(true);
      for (let i = 0; i < events.length; i++) {
        expect(events[i].threadId).toBe(threadId);
        if (i > 0) expect(events[i].id).toBeGreaterThan(events[i - 1].id);
      }
      expect(events[0].id).toBeGreaterThan(before);
      await waitIdle(threadId);
      const t = await getThread(threadId);
      expect(t.lastEventId).toBe(events.at(-1)!.id);
      expect(t.messages.some((m: any) => m.role === "user" && m.text === "hello")).toBe(true);
      expect(t.messages.some((m: any) => m.role === "assistant")).toBe(true);
      // `tools` is optional (old servers omit it) and, when present, well-formed and assistant-only.
      for (const m of t.messages) {
        if (m.tools === undefined) continue;
        expect(m.role).toBe("assistant");
        for (const c of m.tools) {
          expect(typeof c.callId).toBe("string");
          expect(typeof c.name).toBe("string");
          if (c.textOffset !== undefined) expect(c.textOffset).toBeLessThanOrEqual(m.text.length);
        }
      }
    });

    itW("stream with no cursor replays the most recent turn then ends", async () => {
      const events = await runTurn(threadId);
      const again = await readStream(streamPath(threadId));
      expect(again.done).toBe(true);
      expect(again.events).toEqual(events);
    });

    itW("replays buffered events after Last-Event-ID (header and ?from=) within the current turn", async () => {
      const events = await runTurn(threadId);
      const cursor = events[2].id;
      const expected = events.filter((e) => e.id > cursor);
      const viaHeader = await readStream(streamPath(threadId), {
        "Last-Event-ID": String(cursor),
      });
      expect(viaHeader.events).toEqual(expected);
      expect(viaHeader.done).toBe(true);
      const viaQuery = await readStream(`${streamPath(threadId)}?from=${cursor}`);
      expect(viaQuery.events).toEqual(expected);
      const atEnd = await readStream(streamPath(threadId), { "Last-Event-ID": String(events.at(-1)!.id) }, undefined, 400);
      // A cursor at the end of an idle thread holds the stream open until the next turn ends (or ends it with [DONE], an older server):
      // either way no events arrive. Close the client after a short idle window.
      expect(atEnd.events).toEqual([]);
    });

    itW("resumes mid-turn: replay then live, no gaps or duplicates", async () => {
      await waitIdle(threadId);
      await submit(threadId, "resume", "reject");
      const head = await readStream(streamPath(threadId), {}, 2);
      expect(head.events).toHaveLength(2);
      const tail = await readStream(streamPath(threadId), {
        "Last-Event-ID": String(head.events[1].id),
      });
      expect(tail.done).toBe(true);
      const all = [...head.events, ...tail.events];
      expect(all.at(-1)?.type).toBe("turn-end");
      all.forEach((e, i) => {
        if (i > 0) expect(e.id).toBe(all[i - 1].id + 1);
      });
      const full = await readStream(streamPath(threadId));
      expect(full.events).toEqual(all);
    });

    itW("sends a snapshot when the cursor predates the current turn (turn finished)", async () => {
      const first = await runTurn(threadId, "one");
      const second = await runTurn(threadId, "two");
      expect(second[0].id).toBeGreaterThan(first[1].id + 1);
      const s = await readStream(streamPath(threadId), {
        "Last-Event-ID": String(first[1].id),
      });
      expect(s.done).toBe(true);
      expect(s.events).toHaveLength(1);
      const snap = s.events[0];
      expect(snap.type).toBe("snapshot");
      if (snap.type !== "snapshot") return;
      expect(snap.upToId).toBe(second.at(-1)!.id);
      expect(snap.thread.id).toBe(threadId);
      expect(snap.thread.busy).toBe(false);
      expect(snap.thread.lastEventId).toBe(snap.upToId);
      expect(snap.thread.messages.some((m) => m.text === "two")).toBe(true);
      expect(snap.inFlight).toBeUndefined();
    });

    itW("snapshot then live when the stale cursor arrives mid-turn", async () => {
      const prev = await runTurn(threadId, "prev");
      await submit(threadId, "live", "reject");
      const s = await readStream(streamPath(threadId), {
        "Last-Event-ID": String(prev[1].id),
      });
      expect(s.done).toBe(true);
      const snap = s.events[0];
      expect(snap.type).toBe("snapshot");
      if (snap.type !== "snapshot") return;
      const rest = s.events.slice(1);
      expect(rest.at(-1)?.type).toBe("turn-end");
      for (const e of rest) expect(e.id).toBeGreaterThan(snap.upToId);
      if (snap.thread.busy) expect(snap.inFlight?.turnId).toBeTruthy();
    });

    itW("whenBusy=reject on a busy thread is a 409 busy envelope", async () => {
      await waitIdle(threadId);
      await submit(threadId, "first", "reject");
      const res = await submit(threadId, "second", "reject");
      await expectError(res, "busy");
      await waitIdle(threadId);
    });

    itW("whenBusy=steer on a busy thread is acked as steered", async () => {
      await waitIdle(threadId);
      await submit(threadId, "first", "reject");
      const ack = await expectJson(await submit(threadId, "steer me", "steer"), v1Schema("POST", "/v1/threads/:id/submit"));
      expect(ack.disposition).toBe("steered");
      expect(ack.messageId).toBeTruthy();
      await waitIdle(threadId);
    });

    itW("whenBusy=followUp is queued and runs after the current turn", async () => {
      await waitIdle(threadId);
      const before = (await getThread(threadId)).messages.filter((m: any) => m.role === "assistant").length;
      await submit(threadId, "first", "reject");
      const ack = await expectJson(await submit(threadId, "later", "followUp"), v1Schema("POST", "/v1/threads/:id/submit"));
      expect(ack.disposition).toBe("queued");
      const deadline = Date.now() + timeout;
      for (;;) {
        const t = await getThread(threadId);
        if (!t.busy && t.messages.filter((m: any) => m.role === "assistant").length >= before + 2) break;
        if (Date.now() > deadline) throw new Error("follow-up never ran");
        await new Promise((r) => setTimeout(r, 10));
      }
    });

    itW("a queued followUp can be withdrawn, and a taken or unknown submission cannot", async () => {
      await waitIdle(threadId);
      const before = (await getThread(threadId)).messages.filter((m: any) => m.role === "assistant").length;
      const first = await expectJson(await submit(threadId, "first", "reject"), v1Schema("POST", "/v1/threads/:id/submit"));
      // Wait until the first turn is really running, or it could still be queued and withdrawable.
      for (const deadline = Date.now() + timeout; !(await getThread(threadId)).busy;) {
        if (Date.now() > deadline) throw new Error("first turn never started");
        await new Promise((r) => setTimeout(r, 10));
      }
      const queued = await expectJson(await submit(threadId, "withdraw me", "followUp"), v1Schema("POST", "/v1/threads/:id/submit"));
      expect(queued.disposition).toBe("queued");
      const withdraw = (messageId: string) =>
        call(
          v1Path("DELETE /v1/threads/:id/submissions/:messageId", {
            id: threadId,
            messageId,
          }),
          { method: "DELETE" },
        );
      await expectJson(await withdraw(queued.messageId), v1Schema("DELETE", "/v1/threads/:id/submissions/:messageId"));
      await waitIdle(threadId);
      // It never ran: only the first turn answered.
      expect((await getThread(threadId)).messages.filter((m: any) => m.role === "assistant").length).toBe(before + 1);
      // The first submission was taken into a turn: too late.
      await expectError(await withdraw(first.messageId), "conflict");
      await expectError(await withdraw("999999"), "not_found");
    });

    itW("whenBusy is ignored when idle: submit starts a turn", async () => {
      await waitIdle(threadId);
      for (const wb of ["steer", "followUp", "reject"]) {
        const ack = await expectJson(await submit(threadId, "idle", wb), v1Schema("POST", "/v1/threads/:id/submit"));
        expect(ack.disposition).toBe("started");
        await waitIdle(threadId);
      }
    });

    itW("abort ends the turn with turn-end reason aborted", async () => {
      await waitIdle(threadId);
      await submit(threadId, "abort me", "reject");
      const res = await post(v1Path("POST /v1/threads/:id/abort", { id: threadId }), {});
      await expectJson(res, v1Schema("POST", "/v1/threads/:id/abort"));
      const s = await readStream(streamPath(threadId));
      expect(s.done).toBe(true);
      expect(s.events.at(-1)).toMatchObject({
        type: "turn-end",
        reason: "aborted",
      });
      await waitIdle(threadId);
    });

    itW("abort drops queued follow-ups", async () => {
      await waitIdle(threadId);
      await submit(threadId, "first", "reject");
      await submit(threadId, "queued", "followUp");
      await post(v1Path("POST /v1/threads/:id/abort", { id: threadId }), {});
      await waitIdle(threadId);
      await new Promise((r) => setTimeout(r, 100));
      expect((await getThread(threadId)).busy).toBe(false);
    });

    itW("memory actions: unknown wolf is not_found; otherwise a valid result or a memory_unavailable envelope", async () => {
      await expectError(
        await post(
          v1Path("POST /v1/wolves/:name/memory/consolidate", {
            name: "no-such-wolf",
          }),
          {},
        ),
        "not_found",
      );
      await expectError(
        await post(
          v1Path("POST /v1/wolves/:name/memory/promote", {
            name: "no-such-wolf",
          }),
          {},
        ),
        "not_found",
      );
      // A server may or may not run memory for this wolf: both outcomes are legal, nothing else is.
      const c = await post(v1Path("POST /v1/wolves/:name/memory/consolidate", { name: wolf }), {});
      if (c.status === 200 || c.status === 202) v1Schema("POST", "/v1/wolves/:name/memory/consolidate").parse(await c.json());
      else expect(["memory_unavailable", "memory_busy", "busy"]).toContain(await errCode(c.json()));
      const p = await post(v1Path("POST /v1/wolves/:name/memory/promote", { name: wolf }), {});
      if (p.status === 202) expect(["started", "already_running"]).toContain(v1Schema("POST", "/v1/wolves/:name/memory/promote").parse(await p.json()).status);
      else {
        expect(p.status).toBe(409);
        expect(["memory_unavailable", "promote_unavailable"]).toContain(await errCode(p.json()));
      }
    });

    itW("memory read routes: unknown wolf is not_found; otherwise a valid status (any state), topic envelope or work error", async () => {
      for (const path of [
        v1Path("GET /v1/wolves/:name/memory", { name: "no-such-wolf" }),
        v1Path("GET /v1/wolves/:name/memory/topics/:id", {
          name: "no-such-wolf",
          id: "x",
        }),
        v1Path("GET /v1/wolves/:name/memory/observations", {
          name: "no-such-wolf",
        }),
        v1Path("GET /v1/wolves/:name/work/:id/record", {
          name: "no-such-wolf",
          id: "work-x-1234567",
        }),
      ]) {
        await expectError(await call(path), "not_found");
      }
      const s = await call(v1Path("GET /v1/wolves/:name/memory", { name: wolf }));
      expect(s.status).toBe(200);
      v1Schema("GET", "/v1/wolves/:name/memory").parse(await s.json());
      const t = await call(
        v1Path("GET /v1/wolves/:name/memory/topics/:id", {
          name: wolf,
          id: "no-such-topic",
        }),
      );
      expect(t.status).toBeGreaterThanOrEqual(400);
      expect(["not_found", "memory_unavailable"]).toContain(await errCode(t.json()));
      const o = await call(v1Path("GET /v1/wolves/:name/memory/observations", { name: wolf }));
      if (o.status === 200) {
        const pool = v1Schema("GET", "/v1/wolves/:name/memory/observations").parse(await o.json());
        expect(pool.total).toBeGreaterThanOrEqual(pool.observations.length);
      } else {
        expect(o.status).toBe(409);
        expect(await errCode(o.json())).toBe("memory_unavailable");
      }
      await expectError(await call(`${v1Path("GET /v1/wolves/:name/memory/observations", { name: wolf })}?limit=nope`), "invalid_request");
      await expectError(await call(v1Path("GET /v1/wolves/:name/work", { name: "no-such-wolf" })), "not_found");
      await expectError(await call(v1Path("GET /v1/wolves/:name/work", { name: wolf })), "invalid_request");
      const l = await call(`${v1Path("GET /v1/wolves/:name/work", { name: wolf })}?domain=wolfpack`);
      if (l.status === 200) v1Schema("GET", "/v1/wolves/:name/work").parse(await l.json());
      else expect(await errCode(l.json())).toBe("memory_unavailable");
      const w = await call(
        v1Path("GET /v1/wolves/:name/work/:id/record", {
          name: wolf,
          id: "work-x-1234567",
        }),
      );
      expect(w.status).toBeGreaterThanOrEqual(400);
      expect(["not_found", "memory_unavailable"]).toContain(await errCode(w.json()));
    });

    itW(
      "graduation: unknown wolf is not_found, a bad id or confirm body is invalid_request, a start answers a job or a refusal, status and count answer their schemas",
      async () => {
        const preview = (name: string, id: string) =>
          post(
            v1Path("POST /v1/wolves/:name/work/:id/graduate/preview", {
              name,
              id,
            }),
            {},
          );
        const confirm = (name: string, id: string, body: unknown) =>
          post(
            v1Path("POST /v1/wolves/:name/work/:id/graduate/confirm", {
              name,
              id,
            }),
            body,
          );
        const status = (name: string, id: string) =>
          call(
            v1Path("GET /v1/wolves/:name/work/:id/graduate/status", {
              name,
              id,
            }),
          );
        const count = (name: string, id: string) =>
          call(
            v1Path("GET /v1/wolves/:name/work/:id/graduate/observations", {
              name,
              id,
            }),
          );
        await expectError(await preview("no-such-wolf", "work-x-1234567"), "not_found");
        await expectError(await confirm("no-such-wolf", "work-x-1234567", { token: "abc" }), "not_found");
        await expectError(await status("no-such-wolf", "work-x-1234567"), "not_found");
        await expectError(await count("no-such-wolf", "work-x-1234567"), "not_found");
        await expectError(await preview(wolf, "../etc"), "invalid_request");
        await expectError(await confirm(wolf, "work-x-1234567", { nope: 1 }), "invalid_request");
        await expectError(await status(wolf, "../etc"), "invalid_request");
        await expectError(await count(wolf, "../etc"), "invalid_request");
        // A server without a Work API refuses; one with it answers the schemas (a start answers a running job, never the preview itself).
        const answers = [
          [await preview(wolf, "work-x-1234567"), v1Schema("POST", "/v1/wolves/:name/work/:id/graduate/preview")],
          [await confirm(wolf, "work-x-1234567", { token: "deadbeef0000" }), v1Schema("POST", "/v1/wolves/:name/work/:id/graduate/confirm")],
          [await status(wolf, "work-x-1234567"), v1Schema("GET", "/v1/wolves/:name/work/:id/graduate/status")],
          [await count(wolf, "work-x-1234567"), v1Schema("GET", "/v1/wolves/:name/work/:id/graduate/observations")],
        ] as const;
        for (const [res, schema] of answers) {
          if (res.status === 200) schema.parse(await res.json());
          else expect(["memory_unavailable", "not_found"]).toContain(await errCode(res.json()));
        }
      },
    );

    itW("cards: unknown wolf/thread/card are not_found, a bad answer body is invalid_request, the list is valid", async () => {
      await expectError(await call(v1Path("GET /v1/wolves/:name/cards", { name: "no-such-wolf" })), "not_found");
      const list = await call(v1Path("GET /v1/wolves/:name/cards", { name: wolf }));
      expect(list.status).toBe(200);
      v1Schema("GET", "/v1/wolves/:name/cards").parse(await list.json());
      const answer = (id: string, body: unknown) =>
        post(
          v1Path("POST /v1/threads/:id/cards/:callId/answer", {
            id,
            callId: "call-x",
          }),
          body,
        );
      await expectError(await answer("nope/nope", { answers: {} }), "not_found");
      await expectError(await answer(threadId, { nope: 1 }), "invalid_request");
      await expectError(await answer(threadId, { answers: { a: { value: "x" } } }), "not_found");
      const skip = (id: string) =>
        post(
          v1Path("POST /v1/threads/:id/cards/:callId/skip", {
            id,
            callId: "call-x",
          }),
          {},
        );
      await expectError(await skip("nope/nope"), "not_found");
      await expectError(await skip(threadId), "not_found");
    });

    it.runIf(wolfRuntime && !!options.raiseCard)("cards: answering and skipping a pending card answer the submit ack; the card is then gone", async () => {
      await waitIdle(threadId);
      const answered = await options.raiseCard!(threadId);
      const ack = await expectJson(
        await post(
          v1Path("POST /v1/threads/:id/cards/:callId/answer", {
            id: threadId,
            callId: answered,
          }),
          { answers: { answer: { value: "main" } } },
        ),
        v1Schema("POST", "/v1/threads/:id/cards/:callId/answer"),
      );
      expect(["started", "steered", "queued"]).toContain(ack.disposition);
      await expectError(
        await post(
          v1Path("POST /v1/threads/:id/cards/:callId/answer", {
            id: threadId,
            callId: answered,
          }),
          { answers: { answer: { value: "again" } } },
        ),
        "not_found",
      );
      await readStream(streamPath(threadId));
      await waitIdle(threadId);
      const skipped = await options.raiseCard!(threadId);
      const skipAck = await expectJson(
        await post(
          v1Path("POST /v1/threads/:id/cards/:callId/skip", {
            id: threadId,
            callId: skipped,
          }),
          {},
        ),
        v1Schema("POST", "/v1/threads/:id/cards/:callId/skip"),
      );
      expect(["started", "steered", "queued"]).toContain(skipAck.disposition);
      await expectError(
        await post(
          v1Path("POST /v1/threads/:id/cards/:callId/skip", {
            id: threadId,
            callId: skipped,
          }),
          {},
        ),
        "not_found",
      );
      await readStream(streamPath(threadId));
      await waitIdle(threadId);
    });

    itW("settings: defaults, PATCH merges and persists, bad bodies are invalid_request, unknown thread is not_found", async () => {
      const put = (id: string, body: unknown) =>
        call(v1Path("PATCH /v1/threads/:id", { id }), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      await expectError(await call(v1Path("GET /v1/threads/:id/settings", { id: "nope/nope" })), "not_found");
      await expectError(await put("nope/nope", { tier: "fast" }), "not_found");
      const before = await expectJson(await call(v1Path("GET /v1/threads/:id/settings", { id: threadId })), v1Schema("GET", "/v1/threads/:id/settings"));
      expect(before).toMatchObject({
        tier: "main",
        autonomy: "ask",
        steer: true,
      });
      await expectError(await put(threadId, {}), "invalid_request");
      await expectError(await put(threadId, { tier: "huge" }), "invalid_request");
      await expectError(await put(threadId, { autonomy: "yes" }), "invalid_request");
      const one = await expectJson(await put(threadId, { autonomy: "auto-ship" }), v1Schema("PATCH", "/v1/threads/:id"));
      expect(one.settings).toMatchObject({
        tier: "main",
        autonomy: "auto-ship",
      });
      const two = await expectJson(await put(threadId, { tier: "fast" }), v1Schema("PATCH", "/v1/threads/:id"));
      expect(two.settings).toMatchObject({
        tier: "fast",
        autonomy: "auto-ship",
      });
      const read = await expectJson(await call(v1Path("GET /v1/threads/:id/settings", { id: threadId })), v1Schema("GET", "/v1/threads/:id/settings"));
      expect(read).toMatchObject({ tier: "fast", autonomy: "auto-ship" });
      const detail = await expectJson(await call(v1Path("GET /v1/threads/:id", { id: threadId })), v1Schema("GET", "/v1/threads/:id"));
      expect(detail.settings).toEqual({
        tier: "fast",
        autonomy: "auto-ship",
        autoShip: true,
        steer: true,
      });
      const off = await expectJson(await put(threadId, { steer: false }), v1Schema("PATCH", "/v1/threads/:id"));
      expect(off.settings).toMatchObject({ steer: false });
      expect(await expectJson(await call(v1Path("GET /v1/threads/:id/settings", { id: threadId })), v1Schema("GET", "/v1/threads/:id/settings"))).toMatchObject(
        { tier: "fast", steer: false },
      );
      await expectJson(await put(threadId, { tier: "main", autonomy: "ask", steer: true }), v1Schema("PATCH", "/v1/threads/:id"));
    });

    itW(
      "context + compact: stats answer the schema, compact is accepted (also with instructions), bad bodies are invalid_request, unknown thread is not_found",
      async () => {
        const compact = (id: string, body: unknown) => post(v1Path("POST /v1/threads/:id/compact", { id }), body);
        await expectError(await call(v1Path("GET /v1/threads/:id/context", { id: "nope/nope" })), "not_found");
        await expectError(await compact("nope/nope", {}), "not_found");
        await expectError(await compact(threadId, { instructions: 5 }), "invalid_request");
        const before = await expectJson(await call(v1Path("GET /v1/threads/:id/context", { id: threadId })), v1Schema("GET", "/v1/threads/:id/context"));
        expect(before.compactions.count).toBeGreaterThanOrEqual(0);
        await expectJson(await compact(threadId, {}), v1Schema("POST", "/v1/threads/:id/compact"));
        await expectJson(await compact(threadId, { instructions: "keep the plan" }), v1Schema("POST", "/v1/threads/:id/compact"));
      },
    );

    itW("focus: unknown thread is not_found, a bad body or malformed id is invalid_request, a valid focus reads back, delete clears it", async () => {
      const put = (id: string, body: unknown) =>
        call(v1Path("PUT /v1/threads/:id/focus", { id }), {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      await expectError(await call(v1Path("GET /v1/threads/:id/focus", { id: "nope/nope" })), "not_found");
      await expectError(await put("nope/nope", { itemId: "work-x-1234567" }), "not_found");
      await expectError(await put(threadId, {}), "invalid_request");
      await expectError(await put(threadId, { itemId: "../etc" }), "invalid_request");
      const ok = await put(threadId, { itemId: "work-contract-task1" });
      // A server without a Work API answers a refusal; the ones that focus answer the schema and read it back.
      if (ok.status === 200) {
        expect(v1Schema("PUT", "/v1/threads/:id/focus").parse(await ok.json()).itemId).toBe("work-contract-task1");
        const read = await expectJson(await call(v1Path("GET /v1/threads/:id/focus", { id: threadId })), v1Schema("GET", "/v1/threads/:id/focus"));
        expect(read.itemId).toBe("work-contract-task1");
      } else expect(await errCode(ok.json())).toMatch(/^(not_found|memory_unavailable|invalid_request)$/);
      const cleared = await expectJson(
        await call(v1Path("DELETE /v1/threads/:id/focus", { id: threadId }), {
          method: "DELETE",
        }),
        v1Schema("DELETE", "/v1/threads/:id/focus"),
      );
      expect(cleared).toEqual({ workspace: null, itemId: null });
    });

    itW("model: unknown thread is not_found, a bad body is invalid_request, a null model clears and reads back", async () => {
      const put = (id: string, body: unknown) =>
        call(v1Path("PUT /v1/threads/:id/model", { id }), {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      await expectError(await call(v1Path("GET /v1/threads/:id/model", { id: "nope/nope" })), "not_found");
      await expectError(await put("nope/nope", { model: null }), "not_found");
      await expectError(await put(threadId, {}), "invalid_request");
      await expectError(await put(threadId, { model: { provider: "p" } }), "invalid_request");
      await expectJson(await put(threadId, { model: null }), v1Schema("PUT", "/v1/threads/:id/model"));
      expect(await expectJson(await call(v1Path("GET /v1/threads/:id/model", { id: threadId })), v1Schema("GET", "/v1/threads/:id/model"))).toEqual({
        model: null,
      });
    });

    itW("kb routes: unknown wolf is not_found; otherwise a valid graph / entry, or kb_unavailable when not the librarian", async () => {
      for (const path of [
        v1Path("GET /v1/wolves/:name/kb/graph", { name: "no-such-wolf" }),
        v1Path("GET /v1/wolves/:name/kb/entries/:id", {
          name: "no-such-wolf",
          id: "kb-x-1234567",
        }),
      ]) {
        await expectError(await call(path), "not_found");
      }
      const g = await call(v1Path("GET /v1/wolves/:name/kb/graph", { name: wolf }));
      if (g.status === 200) v1Schema("GET", "/v1/wolves/:name/kb/graph").parse(await g.json());
      else {
        expect(g.status).toBe(409);
        expect(await errCode(g.json())).toBe("kb_unavailable");
      }
      const e = await call(
        v1Path("GET /v1/wolves/:name/kb/entries/:id", {
          name: wolf,
          id: "no-such-entry",
        }),
      );
      expect(e.status).toBeGreaterThanOrEqual(400);
      expect(["not_found", "kb_unavailable"]).toContain(await errCode(e.json()));
    });

    it("protocol version: matching or absent is accepted, mismatch is 426 version_mismatch", async () => {
      const ok = await call(v1Path("GET /v1/wolves"), {
        headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION) },
      });
      expect(ok.status).toBe(200);
      await ok.arrayBuffer();
      const bad = await call(v1Path("GET /v1/wolves"), {
        headers: { [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION + 1) },
      });
      expect(bad.status).toBe(426);
      await expectError(bad, "version_mismatch");
      await expectError(
        await call(v1Path("GET /v1/wolves"), {
          headers: { [PROTOCOL_VERSION_HEADER]: "abc" },
        }),
        "invalid_request",
      );
    });
  });
}
