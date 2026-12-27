import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ERROR_HTTP_STATUS, V1_ERROR_STATUS, V1ErrorEnvelopeSchema, HubEventSchema, type ErrorCode } from "../../index.js";
import { v1Path, v1Schema } from "./v1-schema.js";

export interface HubSuiteOptions {
  /** Ready-made request headers (a bearer token) for the operator, for the wolf `w1` and for the wolf `w2` (two different hosts). The server must register w1 and w2. The objects are read when requests are made, so a caller may fill them in `beforeAll` (e.g. with Object.assign). */
  operator: Record<string, string>;
  wolf: Record<string, string>;
  wolf2: Record<string, string>;
  /** A domain the hub holds seeded work in. */
  domain: string;
  /** A thunk (the fixture is seeded in beforeAll) for a seeded item the record route must answer, with the title and kind it must report. */
  record: () => { id: string; title: string; kind: string };
  /** Run the "no/bad credentials is 401" checks (the server enforces auth). Default true. */
  auth?: boolean;
  /** Run the "kb commits" group (`domain` must be a workspace in the hub's pack.yaml). Default true. */
  kbCommits?: boolean;
}

/**
 * The hub-scoped /v1 contract (hubd): work reads for now; later tickets extend it (writes, claim, events, ...).
 * Run against a server seeded with the fixture described by `options`.
 */
export function runHubSuite(baseUrl: () => string, options: HubSuiteOptions): void {
  const call = (path: string, headers: Record<string, string> | undefined = options.operator) => fetch(baseUrl() + path, { headers });
  async function expectError(res: Response, code: ErrorCode): Promise<void> {
    // v1 renamed `unauthorized` to `unauthenticated` (same 401).
    const v1 = code === "unauthorized" ? "unauthenticated" : code;
    expect(res.status).toBe(v1 in V1_ERROR_STATUS ? V1_ERROR_STATUS[v1 as keyof typeof V1_ERROR_STATUS] : ERROR_HTTP_STATUS[code]);
    expect(V1ErrorEnvelopeSchema.parse(await res.json()).error.code).toBe(v1);
  }

  describe("/v1 hub contract", () => {
    describe("work reads", () => {
      it("GET /v1/work?domain= lists the domain's items, matching the schema", async () => {
        const res = await call(`${v1Path("GET /v1/work")}?domain=${encodeURIComponent(options.domain)}`);
        expect(res.status).toBe(200);
        const body = v1Schema("GET", "/v1/work").parse(await res.json()) as { items: { id: string; domain: string }[] };
        expect(body.items.length).toBeGreaterThan(0);
        expect(body.items.every((i) => i.domain === options.domain)).toBe(true);
        expect(body.items.map((i) => i.id)).toContain(options.record().id);
      });

      it("another domain lists nothing; the graduated flag is validated", async () => {
        const other = await call(`${v1Path("GET /v1/work")}?domain=no-such-domain`);
        expect(((await other.json()) as { items: unknown[] }).items).toEqual([]);
        await expectError(await call(`${v1Path("GET /v1/work")}?domain=${options.domain}&graduated=maybe`), "invalid_request");
      });

      it("a missing domain is invalid_request", async () => {
        await expectError(await call(v1Path("GET /v1/work")), "invalid_request");
      });

      it("GET /v1/work/:id/record answers the page data", async () => {
        const res = await call(v1Path("GET /v1/work/:id/record", { id: options.record().id }));
        expect(res.status).toBe(200);
        const rec = v1Schema("GET", "/v1/work/:id/record").parse(await res.json()) as { id: string; title: string; kind: string };
        expect(rec).toMatchObject(options.record());
      });

      it("an unknown item is not_found, a malformed id invalid_request", async () => {
        await expectError(await call(v1Path("GET /v1/work/:id/record", { id: "work-nope-zzzzzzz" })), "not_found");
        await expectError(await call(v1Path("GET /v1/work/:id/record", { id: "../etc" })), "invalid_request");
      });
    });

    describe("contributions", () => {
      const asWolf = () => ({ ...options.wolf, "Content-Type": "application/json" });
      const post = (body: unknown, headers: Record<string, string>) =>
        fetch(baseUrl() + v1Path("POST /v1/contributions"), { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
      const contribution = (from: string) => {
        const body = `Knowledge ${randomBytes(4).toString("hex")}.`;
        return {
          from,
          denTopicId: `suite-${randomBytes(4).toString("hex")}`,
          change: "create",
          contentHash: "sha256:" + createHash("sha256").update(body, "utf-8").digest("hex"),
          prevHash: null,
          domainHint: options.domain,
          summary: "A suite contribution.",
          submitted: "2026-10-01 12:00",
          body,
        };
      };

      it("a valid contribution is accepted (201), and posting it again is an idempotent 200", async () => {
        const c = contribution("w1");
        const res = await post(c, asWolf());
        expect(res.status).toBe(201);
        const ack = v1Schema("POST", "/v1/contributions").parse(await res.json()) as { id: string; wolf: string; duplicate: boolean }; // the whole ack, wolf lane and duplicate flag included
        expect(ack).toMatchObject({ wolf: "w1", duplicate: false });
        expect(ack.id).toMatch(new RegExp(`^${c.denTopicId}-[0-9a-f]{10}\\.md$`));
        const again = await post(c, asWolf());
        expect(again.status).toBe(200);
        expect(((await again.json()) as { duplicate: boolean }).duplicate).toBe(true);
      });

      it("a malformed contribution is invalid_request", async () => {
        const { contentHash: _drop, ...noHash } = contribution("w1");
        await expectError(await post(noHash, asWolf()), "invalid_request");
        await expectError(await post({ ...contribution("w1"), change: "rewrite" }, asWolf()), "invalid_request");
        await expectError(await post("not json", asWolf()), "invalid_request");
      });

      it("a request without credentials is rejected", async () => {
        await expectError(await post(contribution("w1"), { "Content-Type": "application/json" }), "unauthorized");
      });

      it("a wolf posting as a wolf that is not on its host (or unregistered) is rejected", async () => {
        await expectError(await post(contribution("someone-else"), asWolf()), "forbidden");
        await expectError(await post(contribution("w2"), asWolf()), "forbidden");
      });
    });

    describe("work writes", () => {
      const op = options.operator;
      const wolf = options.wolf;
      const send = (method: string, path: string, body?: unknown, actor: Record<string, string> | undefined = op) =>
        fetch(baseUrl() + path, {
          method,
          headers: { "Content-Type": "application/json", ...actor },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      const create = async (extra: Record<string, unknown> = {}) => {
        const res = await send("POST", v1Path("POST /v1/work"), { kind: "task", domain: options.domain, title: "Suite task", assignee: "howler", ...extra });
        expect(res.status).toBe(201);
        return v1Schema("POST", "/v1/work").parse(await res.json()) as { id: string; item: { title: string } };
      };
      const record = async (id: string) =>
        (await (await call(v1Path("GET /v1/work/:id/record", { id }))).json()) as { stage: string; title: string; plan: string; log?: string[] };

      it("POST /v1/work creates an item that reads back", async () => {
        const c = await create();
        expect(c.item.title).toBe("Suite task");
        expect((await record(c.id)).title).toBe("Suite task");
      });

      it("PATCH stage / note / title change the item", async () => {
        const c = await create({ successCriteria: "done when done", assignee: "w1" }); // a wolf changes only the items it holds
        const id = c.id;
        const patch = (body: unknown, actor?: Record<string, string>) => send("PATCH", v1Path("PATCH /v1/work/:id", { id }), body, actor);
        const st = await patch({ stage: "in_build" });
        expect(st.status).toBe(200);
        v1Schema("PATCH", "/v1/work/:id").parse(await st.json());
        expect((await patch({ note: "hello from the suite" })).status).toBe(200);
        expect((await patch({ title: "Renamed" }, wolf)).status).toBe(200);
        const rec = await record(id);
        expect(rec.stage).toBe("in_build");
        expect(rec.title).toBe("Renamed");
      });

      it("PATCH honours If-Match: a stale etag is 412 precondition_failed naming the current one, a matching or absent one is applied", async () => {
        const c = await create();
        const id = c.id;
        const etagOf = async () => ((await record(id)) as unknown as { etag?: string }).etag;
        const recordText = async () => ((await record(id)) as unknown as { record: string }).record;
        const before = await etagOf();
        expect(typeof before).toBe("string");
        const patch = (body: unknown, ifMatch?: string) =>
          send("PATCH", v1Path("PATCH /v1/work/:id", { id }), body, ifMatch === undefined ? op : { ...op, "If-Match": ifMatch });
        // Another writer changes the Record first: the etag moves.
        expect((await patch({ section: { name: "Record", text: "first writer" } })).status).toBe(200);
        const current = await etagOf();
        expect(current).not.toBe(before);
        const stale = await patch({ section: { name: "Record", text: "stale writer" } }, before);
        expect(stale.status).toBe(412);
        expect(await stale.json()).toMatchObject({ error: { code: "precondition_failed", details: { etag: current } } });
        expect(await recordText()).toContain("first writer");
        expect((await patch({ section: { name: "Record", text: "matching writer" } }, current)).status).toBe(200);
        expect(await recordText()).toContain("matching writer");
      });

      it("a placement violation is rejected (invalid_request) and an unadvanceable stage is not_ready", async () => {
        await expectError(
          await send("POST", v1Path("POST /v1/work"), {
            kind: "initiative",
            domain: options.domain,
            title: "x",
            assignee: "howler",
            partOf: options.record().id,
          }),
          "invalid_request",
        );
        const c = await create(); // no success criteria
        await expectError(await send("PATCH", v1Path("PATCH /v1/work/:id", { id: c.id }), { stage: "in_build" }), "not_ready");
        await expectError(await send("PATCH", v1Path("PATCH /v1/work/:id", { id: "work-nope-zzzzzzz" }), { note: "x" }), "not_found");
        await expectError(await send("PATCH", v1Path("PATCH /v1/work/:id", { id: c.id }), {}), "invalid_request");
      });

      it("a missing actor is rejected on every write route", async () => {
        const c = await create();
        await expectError(await send("POST", v1Path("POST /v1/work"), { kind: "task", domain: options.domain, title: "t", assignee: "a" }, {}), "unauthorized");
        await expectError(await send("PATCH", v1Path("PATCH /v1/work/:id", { id: c.id }), { note: "n" }, {}), "unauthorized");
        await expectError(await send("DELETE", v1Path("DELETE /v1/work/:id", { id: c.id }), undefined, {}), "unauthorized");
        await expectError(await send("POST", v1Path("POST /v1/work/:id/graduate", { id: c.id }), undefined, {}), "unauthorized");
      });

      it("a non-operator body or assignee write is rejected", async () => {
        const c = await create();
        await expectError(await send("PATCH", v1Path("PATCH /v1/work/:id", { id: c.id }), { body: "## Plan\n\nx" }, wolf), "forbidden");
        await expectError(await send("PATCH", v1Path("PATCH /v1/work/:id", { id: c.id }), { assignee: "w1" }, wolf), "forbidden");
        expect((await send("PATCH", v1Path("PATCH /v1/work/:id", { id: c.id }), { assignee: "w1" })).status).toBe(200);
      });

      it("hold starts the assignee's ready item (never sets an assignee); another wolf is refused and asked to request an assign", async () => {
        const w2 = options.wolf2;
        const c = await create({ assignee: "w1", successCriteria: "claimed in the suite" });
        const stage = (to: string) => send("PATCH", v1Path("PATCH /v1/work/:id", { id: c.id }), { stage: to });
        const claim = (actor: Record<string, string>) => send("PUT", v1Path("PUT /v1/work/:id/hold", { id: c.id }), undefined, actor);
        expect((await stage("approved")).status).toBe(200);
        await expectError(await claim(w2), "forbidden");
        expect((await record(c.id)).stage).toBe("approved");
        const ok = await claim(wolf);
        expect(ok.status).toBe(200);
        const body = v1Schema("PUT", "/v1/work/:id/hold").parse(await ok.json());
        expect(body.item.stage).toBe("in_build");
        expect(body.item.assignee).toBe("w1");
        expect((await claim(wolf)).status).toBe(200); // already active: idempotent
        await expectError(await send("PUT", v1Path("PUT /v1/work/:id/hold", { id: c.id }), undefined, {}), "unauthorized");
      });

      it("DELETE removes the item; POST graduate marks it graduated", async () => {
        const c = await create();
        const del = await send("DELETE", v1Path("DELETE /v1/work/:id", { id: c.id }));
        expect(del.status).toBe(200);
        expect(v1Schema("DELETE", "/v1/work/:id").parse(await del.json())).toEqual({ deleted: [c.id] });
        await expectError(await call(v1Path("GET /v1/work/:id/record", { id: c.id })), "not_found");
        const g = await create();
        const res = await send("POST", v1Path("POST /v1/work/:id/graduate", { id: g.id }));
        expect(res.status).toBe(200);
        expect(((await res.json()) as { item: { graduated?: string } }).item.graduated).toBeTruthy();
      });
    });

    describe.runIf(options.kbCommits !== false)("kb commits", () => {
      const op = options.operator;
      const wolf = options.wolf;
      const sha = (t: string) => "sha256:" + createHash("sha256").update(t, "utf-8").digest("hex");
      const post = (body: unknown, actor: Record<string, string> | undefined = op) =>
        fetch(baseUrl() + v1Path("POST /v1/kb/commits"), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...actor },
          body: JSON.stringify(body),
        });
      const entryId = () => `kb-${options.domain}-${randomBytes(4).toString("hex").slice(0, 7)}`;
      const entry = (id: string, title: string) => `---\nid: ${id}\ntitle: "${title}"\ndomain: ${options.domain}\n---\n\n# ${title}\n\nBody.\n`;

      it("commits a create then an update, and a stale prevHash is a 409 conflict", async () => {
        const id = entryId();
        const v1 = entry(id, "One");
        const path = `entries/${id}.md`;
        const res = await post({ changes: [{ op: "create", domain: options.domain, path, content: v1, contentHash: sha(v1), prevHash: null }] });
        expect(res.status).toBe(200);
        expect(v1Schema("POST", "/v1/kb/commits").parse(await res.json())).toMatchObject({ committed: 1, entryIds: [id], domains: [options.domain] });
        const v2 = entry(id, "Two");
        const upd = (prev: string) => ({ changes: [{ op: "update", domain: options.domain, path, content: v2, contentHash: sha(v2), prevHash: sha(prev) }] });
        await expectError(await post(upd("not the current content")), "conflict");
        expect((await post(upd(v1))).status).toBe(200);
      });

      it("rejects an invalid entry, an undeclared domain and an escaping path (400)", async () => {
        const id = entryId();
        const bad = (c: Record<string, unknown>) =>
          post({ changes: [{ op: "create", domain: options.domain, path: `entries/${id}.md`, prevHash: null, ...c }] });
        const text = "no frontmatter";
        await expectError(await bad({ content: text, contentHash: sha(text) }), "invalid_request");
        const ok = entry(id, "X");
        await expectError(await bad({ content: ok, contentHash: sha(ok), domain: "no-such-domain-x" }), "invalid_request");
        await expectError(await bad({ content: ok, contentHash: sha(ok), path: "../escape.md" }), "invalid_request");
        await expectError(await bad({ content: ok, contentHash: sha("other") }), "invalid_request");
      });

      it("a wolf is forbidden (403), missing credentials are unauthorized", async () => {
        const body = { changes: [{ op: "create", domain: options.domain, path: "INDEX.md", content: "x", contentHash: sha("x"), prevHash: null }] };
        await expectError(await post(body, wolf), "forbidden");
        await expectError(await post(body, {}), "unauthorized");
      });
    });

    describe("events", () => {
      const op = options.operator;
      type Frame = { id?: string; event: { type: string; id: number; itemId?: string; event?: string } };
      /** Open /v1/events; `next(n)` resolves the next n data frames. */
      async function open(headers: Record<string, string> = {}) {
        const ctl = new AbortController();
        const res = await fetch(baseUrl() + v1Path("GET /v1/events"), { headers: { ...op, ...headers }, signal: ctl.signal });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("text/event-stream");
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = "";
        const next = async (n: number): Promise<Frame[]> => {
          const out: Frame[] = [];
          while (out.length < n) {
            const i = buf.indexOf("\n\n");
            if (i < 0) {
              const r = await reader.read();
              if (r.done) throw new Error("stream ended");
              buf += dec.decode(r.value, { stream: true });
              continue;
            }
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = /^data: (.*)$/m.exec(chunk);
            if (!data) continue; // comment / keepalive
            const json = JSON.parse(data[1]!);
            if (json && typeof json === "object" && "actor" in json) continue; // a typed v1 envelope (F7-7): this suite checks the legacy frames
            out.push({ id: /^id: (.*)$/m.exec(chunk)?.[1], event: HubEventSchema.parse(json) as Frame["event"] });
          }
          return out;
        };
        return { next, close: () => ctl.abort() };
      }
      const create = async () => {
        const res = await fetch(baseUrl() + v1Path("POST /v1/work"), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...op },
          body: JSON.stringify({ kind: "task", domain: options.domain, title: "Events task", assignee: "howler" }),
        });
        expect(res.status).toBe(201);
        return ((await res.json()) as { id: string }).id;
      };

      it("streams work.changed with an increasing sequence, and resumes from Last-Event-ID", async () => {
        const live = await open();
        const id = await create();
        const [first] = await live.next(1);
        expect(first.event).toMatchObject({ type: "work.changed", itemId: id });
        expect(typeof first.event.event).toBe("string");
        expect(first.id).toMatch(/^[0-9a-f]+:\d+$/);
        live.close();
        // Missed while disconnected:
        const id2 = await create();
        const resumed = await open({ "Last-Event-ID": first.id! });
        // Taking frames until id2's own event: the create may have appended more than one ledger event.
        let got: Frame | undefined;
        while (got?.event.itemId !== id2) got = (await resumed.next(1))[0];
        expect(got.event.id).toBeGreaterThan(first.event.id);
        resumed.close();
      });

      it("a cursor the hub cannot replay (another boot) answers resync", async () => {
        const s = await open({ "Last-Event-ID": "deadbeef:1" });
        const [f] = await s.next(1);
        expect(f.event.type).toBe("resync");
        expect(f.id).toMatch(/^[0-9a-f]+:\d+$/);
        s.close();
      });
    });

    describe("pack registry", () => {
      const op = options.operator;
      const wolf = options.wolf;
      const send = async (method: string, path: string, body?: unknown, actor: Record<string, string> = op, packWrite = false) => {
        const tag = packWrite ? (await call(v1Path("GET /v1/pack"))).headers.get("etag") : null;
        return fetch(baseUrl() + path, {
          method,
          headers: { "Content-Type": "application/json", ...actor, ...(tag ? { "If-Match": tag } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      };
      const write = (method: string, path: string, body?: unknown) => send(method, path, body, op, true);

      it("reads are open to any actor; writes need an owner (403 forbidden)", async () => {
        for (const [r, key] of [
          ["GET /v1/machines", "machines"],
          ["GET /v1/wolves", "wolves"],
          ["GET /v1/workspaces", "items"],
        ] as const) {
          const res = await call(v1Path(r));
          expect(res.status).toBe(200);
          expect(Array.isArray(((await res.json()) as Record<string, unknown>)[key])).toBe(true);
        }
        await expectError(await send("POST", v1Path("POST /v1/workspaces"), { name: "suite-dom" }, wolf), "forbidden");
        await expectError(await send("DELETE", v1Path("DELETE /v1/workspaces/:id", { id: "suite-dom" }), undefined, wolf), "forbidden");
        await expectError(await send("POST", v1Path("POST /v1/machines"), { name: "suite-host" }, wolf), "forbidden");
        await expectError(await send("POST", v1Path("POST /v1/workspaces"), { name: "suite-dom" }, {}), "unauthorized");
      });

      it("CRUD over machine, workspace, wolf and its subscription (role); retire marks the wolf retired", async () => {
        const id = randomBytes(3).toString("hex");
        const host = `h-${id}`,
          dom = `d${id}`,
          w = `w-${id}`;
        expect((await write("POST", v1Path("POST /v1/machines"), { name: host, address: "10.0.0.1" })).status).toBe(201);
        expect((await send("POST", v1Path("POST /v1/workspaces"), { name: dom, label: "Suite" })).status).toBe(201);
        const cw = await write("POST", v1Path("POST /v1/wolves"), { name: w, machine: host, roles: { [dom]: "contributor" } });
        expect(cw.status).toBe(201);
        expect(v1Schema("POST", "/v1/wolves").parse(await cw.json())).toMatchObject({ wolf: { name: w, machine: host } });
        await expectError(await write("POST", v1Path("POST /v1/wolves"), { name: w }), "conflict");
        await expectError(await write("POST", v1Path("POST /v1/wolves"), { name: "Bad Name" }), "invalid_request");
        const got = (await (await call(v1Path("GET /v1/wolves/:name", { name: w }))).json()) as { wolf: { roles?: Record<string, string> } };
        expect(got.wolf.roles).toEqual({ [dom]: "contributor" });
        const rt = await write("POST", v1Path("POST /v1/wolves/:name/retire", { name: w }));
        expect(rt.status).toBe(200);
        expect(v1Schema("POST", "/v1/wolves/:name/retire").parse(await rt.json())).toMatchObject({ wolf: { status: "retired" }, released: [] });
        await expectError(await write("POST", v1Path("POST /v1/wolves/:name/retire", { name: `nope-${id}` })), "not_found");
        await expectError(await call(v1Path("GET /v1/machines/:id", { id: "nope" })), "not_found");
        await expectError(await write("DELETE", v1Path("DELETE /v1/machines/:id", { id: host })), "conflict");
        expect((await write("DELETE", v1Path("DELETE /v1/wolves/:name", { name: w }))).status).toBe(200);
        expect((await send("DELETE", v1Path("DELETE /v1/workspaces/:id", { id: dom }))).status).toBe(200);
        expect((await write("DELETE", v1Path("DELETE /v1/machines/:id", { id: host }))).status).toBe(200);
      });
    });

    describe.runIf(options.auth !== false)("auth", () => {
      const path = () => `${v1Path("GET /v1/work")}?domain=${options.domain}`;
      it("a bad bearer token is 401 unauthorized", async () => {
        const bearer = options.operator.Authorization ?? "";
        await expectError(await call(path(), { Authorization: "Bearer not-a-real-token" }), "unauthorized");
        await expectError(await call(path(), { Authorization: bearer.slice(0, -1) + (bearer.endsWith("a") ? "b" : "a") }), "unauthorized");
      });

      it("no credentials is 401 unauthorized", async () => {
        await expectError(await call(path(), {}), "unauthorized");
      });

      it("X-API-Key alone is 401 unauthorized (the shared key is gone)", async () => {
        await expectError(await call(path(), { "X-API-Key": "0123456789abcdef0123456789abcdef" }), "unauthorized");
      });

      it("a forged X-Wolfpack-Actor with a valid token is ignored: the token's identity wins", async () => {
        const forged = { "X-Wolfpack-Actor": JSON.stringify({ id: "howler", kind: "operator" }) };
        const body = {
          changes: [
            {
              op: "create",
              domain: options.domain,
              path: "INDEX.md",
              content: "x",
              contentHash: "sha256:" + createHash("sha256").update("x").digest("hex"),
              prevHash: null,
            },
          ],
        };
        const res = await fetch(baseUrl() + v1Path("POST /v1/kb/commits"), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...options.wolf, ...forged },
          body: JSON.stringify(body),
        });
        await expectError(res, "forbidden"); // still the wolf, not the operator it claims to be
        // a workspace write is owner-only: a wolf token with a forged operator header is still refused
        await expectError(
          await fetch(baseUrl() + v1Path("POST /v1/workspaces"), {
            method: "POST",
            headers: { "Content-Type": "application/json", ...options.wolf, ...forged },
            body: JSON.stringify({ name: "forged-dom" }),
          }),
          "forbidden",
        );
      });
    });
  });
}
