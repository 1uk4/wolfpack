/** KB commits: validation, CAS, actor policy, kb.changed, ledger-level atomicity (failure injection, crash recovery). */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KbChangeSchema, type KbChange } from "@wolfpack/protocol";
import { contentHash, ev, ledgerFile } from "@wolfpack/kb-store/shared";
import { readLedger, readSections, writeSections } from "@wolfpack/kb-curate/librarian";
import { createHubServer as createRawHubServer, type HubServer } from "../../server.js";
import { hubRoots } from "../../ports/layout.js";
import { OP as OP_HEADERS, seedTokens, workerHeaders } from "../../testing/tokens.js";
import { createTokenStore } from "../auth/auth.js";
import { applyKbCommit, acquireKbWriterLock, kbJournalFile, recoverKbCommit } from "./kb-commits.js";
import { writeTestPack } from "../../testing/fixture.js";

/** createHubServer on a data dir that already holds the test operator token and a worker token for host h1. */
const createHubServer = (o: Parameters<typeof createRawHubServer>[0]) => (seedTokens(o.dataDir, ["h1"]), createRawHubServer(o));
const OP = { id: "howler", kind: "operator" } as const;
const SYS = { id: "system", kind: "system" } as const;
const WOLF = { id: "w1", kind: "wolf" } as const;
const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

const entry = (domain: string, id: string, title = "T", body = "Body text.\n") =>
  `---\nid: ${id}\ntitle: "${title}"\ndomain: ${domain}\n---\n\n# ${title}\n\n${body}`;
const ID1 = "kb-alpha-aaaaaaa";
const ID2 = "kb-alpha-bbbbbbb";
const create = (domain: string, id: string, content = entry(domain, id)): KbChange => ({
  op: "create",
  domain,
  path: `entries/${id}.md`,
  content,
  contentHash: contentHash(content),
  prevHash: null,
});
const update = (domain: string, id: string, prev: string, content: string): KbChange => ({
  op: "update",
  domain,
  path: `entries/${id}.md`,
  content,
  contentHash: contentHash(content),
  prevHash: contentHash(prev),
});

/** The credentials a test actor stands for: operator = the console token, wolf = a worker token; system / none = no credentials (system cannot be asserted over HTTP). */
const credsFor = (actor?: { kind: string }): Record<string, string> =>
  actor?.kind === "operator" ? OP_HEADERS : actor?.kind === "wolf" ? workerHeaders("h1") : {};

async function setup(kbFaults?: Parameters<typeof createHubServer>[0]["kbFaults"]) {
  const dir = mkdtempSync(join(tmpdir(), "hubd-kb-"));
  tmp.push(dir);
  const base = join(dir, "kb", "base");
  mkdirSync(base, { recursive: true });
  const hub = await createHubServer({ dataDir: dir, kbFaults });
  servers.push(hub);
  // Declared after the start, so the hub does not create the domain folders the tests below build by hand (symlinks, fresh INDEX.md).
  // beta and wp get an (empty) folder here, so a restart does not create theirs either.
  writeTestPack(dir, { alpha: { label: "Alpha" }, beta: { label: "Beta" }, wp: { label: "WP" } });
  for (const d of ["beta", "wp"]) mkdirSync(join(base, "domains", d, "entries"), { recursive: true });
  const post = (body: unknown, actor?: object) =>
    fetch(hub.url + "/v1/kb/commits", { method: "POST", headers: { "Content-Type": "application/json", ...credsFor(actor) }, body: JSON.stringify(body) });
  const file = (d: string, p: string) => join(base, "domains", d, p);
  const ledger = () => (existsSync(ledgerFile(hub.roots)) ? readFileSync(ledgerFile(hub.roots)) : Buffer.alloc(0));
  /** Every file under kb/base/domains, with bytes. */
  const snapshot = () => {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
      for (const e of existsSync(d) ? readdirSync(d, { withFileTypes: true }) : []) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else out[p] = readFileSync(p, "base64");
      }
    };
    walk(join(dir, "kb", "base", "domains"));
    return out;
  };
  return { dir, hub, post, file, ledger, snapshot, base };
}

describe("KB sections on a running hub (work-wolfpack-YFm2DWx)", () => {
  const sec = (id: string) =>
    ({
      id,
      domain: "alpha",
      parent: null,
      depth: 0,
      label: id,
      title: id,
      centroid: [],
      memberCount: 0,
      childIds: [],
      summary: "s",
      summaryHash: "",
      dirty: false,
      memberCountAtLastLabel: 0,
      created: "2026-11-01",
      updated: "2026-11-01",
    }) as never;
  const inSection = (id: string, section: string) => entry("alpha", id).replace("domain: alpha\n", `domain: alpha\nsection: ${section}\n`);

  it("deleting the last entry of a section drops the section with a section_removed event; a section that still has entries stays", async () => {
    const s = await setup();
    const a = inSection(ID1, "sec-alpha-gone01");
    const b = inSection(ID2, "sec-alpha-kept01");
    await s.post({ changes: [create("alpha", ID1, a), create("alpha", ID2, b)] }, OP);
    writeSections(s.hub.roots, [sec("sec-alpha-gone01"), sec("sec-alpha-kept01")]);
    const res = await s.post({ changes: [{ op: "delete", domain: "alpha", path: `entries/${ID1}.md`, contentHash: null, prevHash: contentHash(a) }] }, OP);
    expect(res.status).toBe(200);
    expect(readSections(s.hub.roots).map((x) => x.id)).toEqual(["sec-alpha-kept01"]);
    expect(readLedger(s.hub.roots).filter((e) => e.t === "section_removed")).toMatchObject([{ sectionId: "sec-alpha-gone01", domain: "alpha" }]);
  });

  it("a non-owner console token cannot delete an entry or remove a section (403, nothing changes); an owner token can (work-wolfpack-fde6B7X)", async () => {
    const s = await setup();
    const a = inSection(ID1, "sec-alpha-full01");
    await s.post({ changes: [create("alpha", ID1, a)] }, OP);
    writeSections(s.hub.roots, [sec("sec-alpha-empty1"), sec("sec-alpha-full01")]);
    const store = createTokenStore(s.dir);
    const guest = store.redeem(store.mintPairingCode({ kind: "console" }).code, "guest", "console").token;
    const send = (path: string, body: unknown) =>
      fetch(s.hub.url + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${guest}` },
        body: JSON.stringify(body),
      });
    const del = { changes: [{ op: "delete", domain: "alpha", path: `entries/${ID1}.md`, contentHash: null, prevHash: contentHash(a) }] };

    const d = await send("/v1/kb/commits", del);
    expect(d.status).toBe(403);
    expect(await d.json()).toMatchObject({ error: { code: "forbidden", message: "only an owner device can do this" } });
    expect(existsSync(s.file("alpha", `entries/${ID1}.md`))).toBe(true);
    expect((await send("/v1/kb/sections/remove", { domain: "alpha", sectionId: "sec-alpha-empty1" })).status).toBe(403);
    expect(readSections(s.hub.roots).length).toBe(2);
    // non-delete commits stay open to a non-owner console token
    expect((await send("/v1/kb/commits", { changes: [create("alpha", ID2, entry("alpha", ID2))] })).status).toBe(200);

    expect((await s.post(del, OP)).status).toBe(200);
  });

  describe("POST /v1/kb/sections/remove", () => {
    const remove = (s: Awaited<ReturnType<typeof setup>>, body: unknown, actor: object = OP) =>
      fetch(s.hub.url + "/v1/kb/sections/remove", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...credsFor(actor) },
        body: JSON.stringify(body),
      });

    it("removes an empty section (dry run first changes nothing), refuses a non-empty one 409, an unknown one 404, a worker 403", async () => {
      const s = await setup();
      const a = inSection(ID1, "sec-alpha-full01");
      await s.post({ changes: [create("alpha", ID1, a)] }, OP);
      writeSections(s.hub.roots, [sec("sec-alpha-empty1"), sec("sec-alpha-full01")]);

      const dry = await remove(s, { domain: "alpha", sectionId: "sec-alpha-empty1", dryRun: true });
      expect(dry.status).toBe(200);
      expect(await dry.json()).toEqual({ status: "would_remove", removed: ["sec-alpha-empty1"] });
      expect(readSections(s.hub.roots).length).toBe(2);

      expect((await remove(s, { domain: "alpha", sectionId: "sec-alpha-full01" })).status).toBe(409);
      expect((await remove(s, { domain: "alpha", sectionId: "sec-alpha-nope001" })).status).toBe(404);
      expect((await remove(s, { domain: "alpha", sectionId: "sec-alpha-empty1" }, WOLF)).status).toBe(403);
      expect(readSections(s.hub.roots).length).toBe(2);

      const real = await remove(s, { domain: "alpha", sectionId: "sec-alpha-empty1" });
      expect(real.status).toBe(200);
      expect(await real.json()).toEqual({ status: "removed", removed: ["sec-alpha-empty1"] });
      expect(readSections(s.hub.roots).map((x) => x.id)).toEqual(["sec-alpha-full01"]);
      expect(readLedger(s.hub.roots).filter((e) => e.t === "section_removed")).toMatchObject([{ sectionId: "sec-alpha-empty1" }]);
    });
  });
});

describe("POST /v1/kb/commits", () => {
  it("create, section move, delete and a commit into an unknown section keep _sections.json entryIds equal to the section lines", async () => {
    const s = await setup();
    const sec = (id: string) => ({
      id,
      domain: "alpha",
      parent: null,
      depth: 0,
      label: id,
      title: id,
      centroid: [],
      memberCount: 0,
      childIds: [],
      summary: "s",
      summaryHash: "",
      dirty: false,
      memberCountAtLastLabel: 0,
      created: "2026-11-01",
      updated: "2026-11-01",
    });
    const inSection = (id: string, section: string) => entry("alpha", id).replace("domain: alpha\n", `domain: alpha\nsection: ${section}\n`);
    const ID3 = "kb-alpha-ccccccc";
    writeSections(s.hub.roots, [
      { ...sec("sec-alpha-one0001"), entryIds: [] },
      { ...sec("sec-alpha-two0002"), entryIds: [] },
    ] as never);
    const ids = () => Object.fromEntries(readSections(s.hub.roots).map((x) => [String(x.id), x.entryIds]));
    const a = inSection(ID1, "sec-alpha-one0001");
    const b = inSection(ID2, "sec-alpha-two0002");
    await s.post({ changes: [create("alpha", ID1, a), create("alpha", ID2, b)] }, OP);
    expect(ids()).toEqual({ "sec-alpha-one0001": [ID1], "sec-alpha-two0002": [ID2] });
    // move ID1 to section two and delete ID2 in one batch
    const a2 = inSection(ID1, "sec-alpha-two0002");
    await s.post(
      { changes: [update("alpha", ID1, a, a2), { op: "delete", domain: "alpha", path: `entries/${ID2}.md`, contentHash: null, prevHash: contentHash(b) }] },
      OP,
    );
    expect(ids()).toEqual({ "sec-alpha-one0001": [], "sec-alpha-two0002": [ID1] });
    // an entry whose section the tree does not list: membership stays as it was (nothing dropped, nothing invented)
    await s.post({ changes: [create("alpha", ID3, inSection(ID3, "sec-alpha-nope000"))] }, OP);
    expect(ids()).toEqual({ "sec-alpha-one0001": [], "sec-alpha-two0002": [ID1] });
    // moving ID1 into the unknown section must not lose it from its old section either
    await s.post({ changes: [update("alpha", ID1, a2, inSection(ID1, "sec-alpha-nope000"))] }, OP);
    expect(ids()).toEqual({ "sec-alpha-one0001": [], "sec-alpha-two0002": [ID1] });
  });

  it("commits a batch (create, update, delete, registry/digest/INDEX), appends the ledger, emits kb.changed per domain", async () => {
    const s = await setup();
    const events: unknown[] = [];
    const ctl = new AbortController();
    const sse = await fetch(s.hub.url + "/v1/events", { headers: OP_HEADERS, signal: ctl.signal });
    const reader = sse.body!.getReader();
    const pump = (async () => {
      const dec = new TextDecoder();
      try {
        for (;;) {
          const r = await reader.read();
          if (r.done) return;
          for (const m of dec.decode(r.value).matchAll(/^data: (.*)$/gm)) events.push(JSON.parse(m[1]));
        }
      } catch {
        /* aborted */
      }
    })();
    const r1 = await s.post(
      {
        changes: [
          create("alpha", ID1),
          create("alpha", ID2),
          create("beta", "kb-beta-ccccccc"),
          { op: "create", domain: "alpha", path: "INDEX.md", content: "# idx\n", contentHash: contentHash("# idx\n"), prevHash: null },
          { op: "create", domain: "alpha", path: "_digest.json", content: "{}", contentHash: contentHash("{}"), prevHash: null },
        ],
      },
      OP,
    );
    expect(r1.status).toBe(200);
    const out = await r1.json();
    expect(out).toMatchObject({ committed: 5, entryIds: [ID1, ID2, "kb-beta-ccccccc"], domains: ["alpha", "beta"] });
    expect(readFileSync(s.file("alpha", `entries/${ID1}.md`), "utf8")).toBe(entry("alpha", ID1));
    const v2 = entry("alpha", ID1, "T2");
    const r2 = await s.post(
      {
        changes: [
          update("alpha", ID1, entry("alpha", ID1), v2),
          { op: "delete", domain: "alpha", path: `entries/${ID2}.md`, contentHash: null, prevHash: contentHash(entry("alpha", ID2)) },
        ],
      },
      OP,
    );
    expect(r2.status).toBe(200);
    expect(existsSync(s.file("alpha", `entries/${ID2}.md`))).toBe(false);
    const led = readLedger(s.hub.roots);
    expect(led.map((e) => e.t)).toEqual(["entry_written", "entry_written", "entry_written", "entry_written", "entry_retired"]);
    expect(led[3]).toMatchObject({ entryId: ID1, action: "merge" });
    await new Promise((r) => setTimeout(r, 200));
    ctl.abort();
    await pump;
    const kb = (events as { type: string; entryIds?: string[]; domain?: string }[]).filter((e) => e.type === "kb.changed");
    expect(kb).toEqual([
      expect.objectContaining({ entryIds: [ID1, ID2], domain: "alpha" }),
      expect.objectContaining({ entryIds: ["kb-beta-ccccccc"], domain: "beta" }),
      expect.objectContaining({ entryIds: [ID1, ID2], domain: "alpha" }), // the second batch: one event per domain
    ]);
  });

  it("a stale prevHash is 409 conflict and the whole batch (files + ledger) is untouched", async () => {
    const s = await setup();
    await s.post({ changes: [create("alpha", ID1)] }, OP);
    const before = { snap: s.snapshot(), led: s.ledger() };
    const res = await s.post({ changes: [create("alpha", ID2), update("alpha", ID1, "stale text", entry("alpha", ID1, "X"))] }, OP);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "conflict", details: { path: `alpha/entries/${ID1}.md` } } });
    expect(s.snapshot()).toEqual(before.snap);
    expect(s.ledger().equals(before.led)).toBe(true);
    // creating over an existing file (prevHash null) is stale too
    expect((await s.post({ changes: [create("alpha", ID1)] }, OP)).status).toBe(409);
  });

  const den = (path: string, content: string, prev: string | null = null): KbChange =>
    ({
      op: prev === null ? "create" : "update",
      domain: "_den",
      path,
      content,
      contentHash: contentHash(content),
      prevHash: prev === null ? null : contentHash(prev),
    }) as KbChange;
  const append = (...lines: string[]): KbChange => ({ op: "append", domain: "_den", path: "ledger/events.jsonl", lines }) as unknown as KbChange;
  const ver = (id: string, content = "snapshot\n"): KbChange => ({
    op: "create",
    domain: "alpha",
    path: `versions/${id}/2026-12-01T00-00-00Z.md`,
    content,
    contentHash: contentHash(content),
    prevHash: null,
  });
  const lines = new Map<string, string>();
  const evLine = (id: string) => lines.get(id) ?? (lines.set(id, JSON.stringify(ev.entryRetired(id, "test"))), lines.get(id)!);
  const revOf = async (s: Awaited<ReturnType<typeof setup>>, d: string) =>
    ((await (await fetch(`${s.hub.url}/v1/kb/domains/${d}/changes?since=0`, { headers: OP_HEADERS })).json()) as { revision: number }).revision;
  const kbEvents = async (s: Awaited<ReturnType<typeof setup>>) => {
    const events: { type: string }[] = [];
    const ctl = new AbortController();
    const reader = (await fetch(s.hub.url + "/v1/events", { headers: OP_HEADERS, signal: ctl.signal })).body!.getReader();
    const pump = (async () => {
      const dec = new TextDecoder();
      try {
        for (;;) {
          const r = await reader.read();
          if (r.done) return;
          for (const m of dec.decode(r.value).matchAll(/^data: (.*)$/gm)) events.push(JSON.parse(m[1]));
        }
      } catch {
        /* aborted */
      }
    })();
    return {
      kb: async () => {
        await new Promise((r) => setTimeout(r, 200));
        return events.filter((e) => e.type === "kb.changed");
      },
      stop: async () => {
        ctl.abort();
        await pump;
      },
    };
  };

  it("a den-only batch (sections + ledger append) creates no revision and no kb.changed, and moves no domain's revision", async () => {
    const s = await setup();
    await s.post({ changes: [create("alpha", ID1)] }, OP);
    const rev = await revOf(s, "alpha");
    const watch = await kbEvents(s);
    const res = await s.post({ changes: [den("sections/_sections.json", "[]"), append(evLine(ID1))] }, OP);
    expect(res.status).toBe(200);
    expect(readFileSync(join(s.dir, "sections", "_sections.json"), "utf8")).toBe("[]");
    expect(
      readFileSync(join(s.dir, "ledger", "events.jsonl"), "utf8")
        .trim()
        .split("\n")
        .pop(),
    ).toBe(evLine(ID1));
    expect(existsSync(join(s.dir, "kb-rev", "_den"))).toBe(false);
    expect(await revOf(s, "alpha")).toBe(rev);
    expect(await watch.kb()).toEqual([]);
    await watch.stop();
  });

  it("a mixed batch (entry + versions snapshot + ledger append) commits atomically, moves the domain revision by its synced files only, and writes the entry's own event before the appended lines", async () => {
    const s = await setup();
    await s.post({ changes: [create("alpha", ID2)] }, OP);
    const before = await revOf(s, "alpha");
    const res = await s.post({ changes: [create("alpha", ID1), ver(ID1), append(evLine("kb-alpha-zzzzzzz"), evLine("kb-alpha-yyyyyyy"))] }, OP);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ domains: ["alpha"], entryIds: [ID1] });
    expect(await revOf(s, "alpha")).toBe(before + 2); // the entry and the versions file; the ledger append adds none
    expect(existsSync(s.file("alpha", `versions/${ID1}/2026-12-01T00-00-00Z.md`))).toBe(true);
    expect(
      readLedger(s.hub.roots)
        .slice(-3)
        .map((e) => `${e.t}:${(e as { entryId: string }).entryId}`),
    ).toEqual([`entry_written:${ID1}`, "entry_retired:kb-alpha-zzzzzzz", "entry_retired:kb-alpha-yyyyyyy"]);
  });

  it("rejects a whole-file write or delete of the ledger, and an append with a line that is not a ledger event", async () => {
    const s = await setup();
    expect((await s.post({ changes: [den("ledger/events.jsonl", evLine(ID1) + "\n")] }, OP)).status).toBe(400);
    await s.post({ changes: [append(evLine(ID1))] }, OP);
    const cur = readFileSync(join(s.dir, "ledger", "events.jsonl"), "utf8");
    expect((await s.post({ changes: [den("ledger/events.jsonl", "", cur)] }, OP)).status).toBe(400);
    expect(
      (await s.post({ changes: [{ op: "delete", domain: "_den", path: "ledger/events.jsonl", contentHash: null, prevHash: contentHash(cur) }] }, OP)).status,
    ).toBe(400);
    for (const lines of [["not json"], ['{"t":"x"}'], [evLine(ID1) + "\n" + evLine(ID1)]])
      expect((await s.post({ changes: [append(...lines)] }, OP)).status, lines[0]).toBe(400);
    expect(readFileSync(join(s.dir, "ledger", "events.jsonl"), "utf8")).toBe(cur);
  });

  it("sections: a stale prevHash is 409 and non-array content is 400, both leaving the file as it was", async () => {
    const s = await setup();
    expect((await s.post({ changes: [den("sections/_sections.json", "[]")] }, OP)).status).toBe(200);
    expect((await s.post({ changes: [den("sections/_sections.json", '["a"]', "[1]")] }, OP)).status).toBe(409);
    expect((await s.post({ changes: [den("sections/_sections.json", "{}", "[]")] }, OP)).status).toBe(400);
    expect(readFileSync(join(s.dir, "sections", "_sections.json"), "utf8")).toBe("[]");
  });

  it("refuses a symlinked sections/ or ledger/ directory", async () => {
    const s = await setup();
    const out = mkdtempSync(join(tmpdir(), "hubd-kb-out-"));
    tmp.push(out);
    rmSync(join(s.dir, "sections"), { recursive: true, force: true });
    rmSync(join(s.dir, "ledger"), { recursive: true, force: true });
    symlinkSync(out, join(s.dir, "sections"));
    symlinkSync(out, join(s.dir, "ledger"));
    expect((await s.post({ changes: [den("sections/_sections.json", "[]")] }, OP)).status).toBe(400);
    expect((await s.post({ changes: [append(evLine(ID1))] }, OP)).status).toBe(400);
    expect(readdirSync(out)).toEqual([]);
  });

  it("an appended ledger line is rolled back with the batch on a crash, and recovery restores a journalled den file", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-den-crash-"));
    tmp.push(dir);
    const roots = hubRoots(dir);
    mkdirSync(roots.kbBase, { recursive: true });
    writeTestPack(dir, { alpha: {} });
    mkdirSync(join(dir, "sections"), { recursive: true });
    writeFileSync(join(dir, "sections", "_sections.json"), "[]");
    applyKbCommit(roots, dir, { changes: [append(evLine("kb-alpha-xxxxxxx"))] });
    const snap = () => ({
      led: readFileSync(ledgerFile(roots), "utf8"),
      sec: readFileSync(join(dir, "sections", "_sections.json"), "utf8"),
      e: existsSync(join(roots.kbBase, "domains/alpha/entries", `${ID1}.md`)),
    });
    const before = snap();
    expect(() =>
      applyKbCommit(
        roots,
        dir,
        { changes: [create("alpha", ID1), den("sections/_sections.json", '["x"]', "[]"), append(evLine("kb-alpha-wwwwwww"))] },
        {
          crash: true,
          at: (st) => {
            if (st === "journal-drop") throw new Error("crash");
          },
        },
      ),
    ).toThrow();
    expect(snap()).not.toEqual(before);
    expect(recoverKbCommit(roots, dir)).toBe(true);
    expect(snap()).toEqual(before);
  });

  it("rejects den paths under a real domain, real paths under _den and an append outside _den (the per-change schema, for every parser)", async () => {
    const s = await setup();
    const before = s.snapshot();
    const c = (domain: string, path: string): KbChange => ({ op: "create", domain, path, content: "x", contentHash: contentHash("x"), prevHash: null });
    for (const bad of [
      c("alpha", "versions/../../x.md"),
      c("alpha", "versions/../x/y.md"),
      c("alpha", "versions//y.md"),
      c("alpha", "/versions/a/b.md"),
      c("alpha", "sections/_sections.json"),
      c("_den", "entries/kb-alpha-aaaaaaa.md"),
      c("_den", "versions/a/b.md"),
      c("_den", "INDEX.md"),
      c("_den", "ledger/../x"),
      c("_den", "/etc/passwd"),
      c("_den", "ledger/work-events.jsonl"),
      { ...append(evLine(ID1)), domain: "alpha" } as KbChange,
    ]) {
      expect((await s.post({ changes: [bad] }, OP)).status, bad.path).toBe(400);
      expect(KbChangeSchema.safeParse(bad).success, `schema ${bad.domain}/${bad.path}`).toBe(false);
    }
    expect(s.snapshot()).toEqual(before);
    expect(existsSync(join(s.dir, "x.md"))).toBe(false);
  });

  it("rejects an invalid entry, an undeclared domain, a bad contentHash and escaping paths, leaving everything untouched", async () => {
    const s = await setup();
    const before = { snap: s.snapshot(), led: s.ledger() };
    const good = create("alpha", ID1);
    const cases: KbChange[] = [
      create("alpha", ID2, "no frontmatter"),
      create("alpha", ID2, entry("beta", ID2)), // domain mismatch
      create("alpha", ID2, entry("alpha", ID1)), // id != file name
      create("gamma", "kb-gamma-aaaaaaa"), // undeclared
      { ...create("alpha", ID2), contentHash: contentHash("other") },
      { op: "create", domain: "alpha", path: "../beta/INDEX.md", content: "x", contentHash: contentHash("x"), prevHash: null } as KbChange,
      { op: "create", domain: "alpha", path: "/etc/passwd", content: "x", contentHash: contentHash("x"), prevHash: null } as KbChange,
      { op: "create", domain: "alpha", path: "entries/../x.md", content: "x", contentHash: contentHash("x"), prevHash: null } as KbChange,
      { op: "create", domain: "alpha", path: "work/x.md", content: "x", contentHash: contentHash("x"), prevHash: null } as KbChange,
      { op: "create", domain: "../alpha", path: "INDEX.md", content: "x", contentHash: contentHash("x"), prevHash: null },
      { op: "create", domain: "alpha", path: "_digest.json", content: "[not json", contentHash: contentHash("[not json"), prevHash: null },
      { op: "create", domain: "alpha", path: "_digest.json", content: "null", contentHash: contentHash("null"), prevHash: null },
      { op: "create", domain: "alpha", path: "_digest.json", content: "[1]", contentHash: contentHash("[1]"), prevHash: null },
      create("wp", "kb-wp-foo-aaaaaaa"), // the id's domain part must be exactly the declared domain
      create("alpha", "kb-alpha-AAAAAAA"), // case-insensitive collision with ID1 in the same batch
    ];
    for (const bad of cases) {
      const res = await s.post({ changes: [good, bad] }, OP);
      expect(res.status, JSON.stringify(bad).slice(0, 80)).toBe(400);
    }
    expect((await s.post({ changes: [good, good] }, OP)).status).toBe(400); // duplicate path
    expect(s.snapshot()).toEqual(before.snap);
    expect(s.ledger().equals(before.led)).toBe(true);
  });

  it("refuses a symlinked domain directory", async () => {
    const s = await setup();
    const outside = mkdtempSync(join(tmpdir(), "hubd-kb-out-"));
    tmp.push(outside);
    mkdirSync(join(s.base, "domains"), { recursive: true });
    symlinkSync(outside, join(s.base, "domains", "alpha"));
    expect((await s.post({ changes: [create("alpha", ID1)] }, OP)).status).toBe(400);
    expect(readdirSync(outside)).toEqual([]);
  });

  it("refuses a symlinked directory or file as a write target", async () => {
    const s = await setup();
    const outside = mkdtempSync(join(tmpdir(), "hubd-kb-out-"));
    tmp.push(outside);
    mkdirSync(join(s.base, "domains", "alpha"), { recursive: true });
    symlinkSync(outside, join(s.base, "domains", "alpha", "entries"));
    expect((await s.post({ changes: [create("alpha", ID1)] }, OP)).status).toBe(400);
    expect(readdirSync(outside)).toEqual([]);
    rmSync(join(s.base, "domains", "alpha", "entries"));
    writeFileSync(join(outside, "t"), "secret");
    symlinkSync(join(outside, "t"), join(s.base, "domains", "alpha", "INDEX.md"));
    const cur = "secret";
    expect(
      (
        await s.post(
          { changes: [{ op: "update", domain: "alpha", path: "INDEX.md", content: "x", contentHash: contentHash("x"), prevHash: contentHash(cur) }] },
          OP,
        )
      ).status,
    ).toBe(400);
    expect(readFileSync(join(outside, "t"), "utf8")).toBe("secret");
  });

  it("actor policy: wolf token 403 forbidden, no credentials 401, system cannot be asserted over HTTP; in-process commitKb allows system and operator", async () => {
    const s = await setup();
    const body = { changes: [create("alpha", ID1)] };
    expect((await s.post(body, WOLF)).status).toBe(403);
    expect(await (await s.post(body, WOLF)).json()).toMatchObject({ error: { code: "forbidden" } });
    expect((await s.post(body)).status).toBe(401);
    expect((await s.post(body, SYS)).status).toBe(401);
    expect(existsSync(s.file("alpha", `entries/${ID1}.md`))).toBe(false);
    await expect(s.hub.commitKb(WOLF, body)).rejects.toMatchObject({ code: "forbidden" });
    await expect(s.hub.commitKb(SYS, body)).resolves.toMatchObject({ committed: 1 });
    await expect(s.hub.commitKb(OP, { changes: [create("alpha", ID2)] })).resolves.toMatchObject({ committed: 1 });
  });

  it("rejects malformed bodies (400) and bodies over the 8 MiB cap", async () => {
    const s = await setup();
    expect((await s.post({ changes: [] }, OP)).status).toBe(400);
    expect((await s.post({ changes: [{ op: "create", domain: "alpha", path: "INDEX.md" }] }, OP)).status).toBe(400);
    expect((await s.post({ changes: [create("alpha", ID1)], extra: 1 }, OP)).status).toBe(400);
    const big = "x".repeat(9 * 1024 * 1024);
    const res = await s.post(
      { changes: [{ op: "create", domain: "alpha", path: "INDEX.md", content: big, contentHash: contentHash(big), prevHash: null }] },
      OP,
    );
    expect(res.status).toBe(400);
  });
});

describe("in-process commitKb validates the request", () => {
  it("bad prevHash, a missing field and more than 500 changes are invalid_request", async () => {
    const s = await setup();
    const c = create("alpha", ID1);
    await expect(s.hub.commitKb(SYS, { changes: [{ ...c, prevHash: "nope" }] } as never)).rejects.toMatchObject({ code: "invalid_request" });
    const { content: _c, ...noContent } = c as KbChange & { content: string };
    await expect(s.hub.commitKb(SYS, { changes: [noContent] } as never)).rejects.toMatchObject({ code: "invalid_request" });
    await expect(s.hub.commitKb(OP, { changes: Array.from({ length: 501 }, () => c) })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(s.hub.commitKb(OP, {} as never)).rejects.toMatchObject({ code: "invalid_request" });
    expect(existsSync(s.file("alpha", `entries/${ID1}.md`))).toBe(false);
  });
});

describe("ledger-level atomicity", () => {
  const batch = (): KbChange[] => [
    create("alpha", ID1),
    create("alpha", ID2),
    { op: "create", domain: "alpha", path: "INDEX.md", content: "# i\n", contentHash: contentHash("# i\n"), prevHash: null },
  ];

  for (const stage of ["journal", "file:0", "file:1", "file:2", "ledger", "journal-drop"]) {
    it(`an in-process failure at ${stage} rolls everything back (files, ledger, journal)`, async () => {
      let fail = false;
      const s = await setup({
        at: (st) => {
          if (fail && st === stage) throw new Error("injected");
        },
      });
      // a pre-existing entry + ledger content that must survive byte-for-byte
      await s.post({ changes: [create("beta", "kb-beta-ccccccc")] }, OP);
      const prior = entry("alpha", "kb-alpha-ddddddd");
      await s.post({ changes: [create("alpha", "kb-alpha-ddddddd", prior)] }, OP);
      const before = { snap: s.snapshot(), led: s.ledger() };
      fail = true;
      const res = await s.post({ changes: [...batch(), update("alpha", "kb-alpha-ddddddd", prior, entry("alpha", "kb-alpha-ddddddd", "changed"))] }, OP);
      expect(res.status).toBe(502);
      expect(s.snapshot()).toEqual(before.snap);
      expect(s.ledger().equals(before.led)).toBe(true);
      expect(existsSync(kbJournalFile(s.dir))).toBe(false);
      fail = false;
      expect((await s.post({ changes: batch() }, OP)).status).toBe(200); // the writer still works
    });
  }

  for (const stage of ["file:1", "ledger", "journal-drop"]) {
    it(`a crash at ${stage} is rolled back by startup recovery`, () => {
      const dir = mkdtempSync(join(tmpdir(), "hubd-kb-crash-"));
      tmp.push(dir);
      const roots = hubRoots(dir);
      mkdirSync(roots.kbBase, { recursive: true });
      mkdirSync(join(dir, "run"), { recursive: true });
      writeTestPack(dir, { alpha: {} });
      const prior = entry("alpha", ID1);
      applyKbCommit(roots, dir, { changes: [create("alpha", ID1, prior)] });
      const snap = () => ({
        f: readFileSync(join(roots.kbBase, "domains/alpha/entries", `${ID1}.md`), "base64"),
        has2: existsSync(join(roots.kbBase, "domains/alpha/entries", `${ID2}.md`)),
        led: readFileSync(ledgerFile(roots), "base64"),
      });
      const before = snap();
      expect(() =>
        applyKbCommit(
          roots,
          dir,
          { changes: [update("alpha", ID1, prior, entry("alpha", ID1, "new")), create("alpha", ID2)] },
          {
            crash: true,
            at: (st) => {
              if (st === stage) throw new Error("crash");
            },
          },
        ),
      ).toThrow();
      expect(existsSync(kbJournalFile(dir))).toBe(true);
      expect(snap()).not.toEqual(before); // the crash left a partial batch
      // a restarting hub takes the lock and recovers
      expect(recoverKbCommit(roots, dir)).toBe(true);
      expect(snap()).toEqual(before);
      expect(existsSync(kbJournalFile(dir))).toBe(false);
      expect(recoverKbCommit(roots, dir)).toBe(false);
    });
  }

  it("a hub restart over a crashed batch recovers it before serving", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-restart-"));
    tmp.push(dir);
    const roots = hubRoots(dir);
    mkdirSync(roots.kbBase, { recursive: true });
    writeTestPack(dir, { alpha: {} });
    expect(() =>
      applyKbCommit(
        roots,
        dir,
        { changes: [create("alpha", ID1)] },
        {
          crash: true,
          at: (st) => {
            if (st === "ledger") throw new Error("crash");
          },
        },
      ),
    ).toThrow();
    expect(existsSync(join(roots.kbBase, "domains/alpha/entries", `${ID1}.md`))).toBe(true);
    const hub = await createHubServer({ dataDir: dir });
    servers.push(hub);
    expect(existsSync(join(roots.kbBase, "domains/alpha/entries", `${ID1}.md`))).toBe(false);
    expect(existsSync(kbJournalFile(dir))).toBe(false);
  });

  it("the KB writer lock admits one holder and recovers a dead owner's lock", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-lock-"));
    tmp.push(dir);
    const a = acquireKbWriterLock(dir);
    expect(() => acquireKbWriterLock(dir)).toThrow(/already has a writer/);
    a.release();
    acquireKbWriterLock(dir).release();
    mkdirSync(join(dir, "run"), { recursive: true });
    writeFileSync(join(dir, "run", "kb-writer.lock"), JSON.stringify({ pid: 2 ** 22 + 12345 }));
    acquireKbWriterLock(dir).release();
  });

  it("a failed rollback poisons the writer, the journal stays untouched, and a restart recovers byte-identical", async () => {
    let mode: "off" | "both" = "off";
    const s = await setup({
      at: (st) => {
        if (mode === "both" && (st === "file:1" || st === "rollback")) throw new Error("injected");
      },
    });
    const prior = entry("alpha", ID1);
    await s.post({ changes: [create("alpha", ID1, prior)] }, OP);
    const before = { snap: s.snapshot(), led: s.ledger() };
    mode = "both";
    const res = await s.post(
      { changes: [update("alpha", ID1, prior, entry("alpha", ID1, "new")), create("alpha", ID2), create("alpha", "kb-alpha-eeeeeee")] },
      OP,
    );
    expect(res.status).toBe(502);
    const msg = ((await res.json()) as { error: { message: string } }).error.message;
    expect(msg).toMatch(/restart/);
    expect(msg).not.toMatch(/was rolled back/);
    const jf = kbJournalFile(s.dir);
    const journalBytes = readFileSync(jf);
    const partial = s.snapshot();
    expect(partial).not.toEqual(before.snap);
    mode = "off";
    const next = await s.post({ changes: [create("alpha", "kb-alpha-fffffff")] }, OP);
    expect(next.status).toBe(502);
    expect(((await next.json()) as { error: { message: string } }).error.message).toMatch(/restart/);
    expect(readFileSync(jf).equals(journalBytes)).toBe(true);
    expect(s.snapshot()).toEqual(partial);
    await servers.pop()!.close();
    const hub2 = await createHubServer({ dataDir: s.dir });
    servers.push(hub2);
    expect(s.snapshot()).toEqual(before.snap);
    expect(readFileSync(ledgerFile(hub2.roots)).equals(before.led)).toBe(true);
    expect(existsSync(jf)).toBe(false);
  });

  it("a journal already on disk makes applyKbCommit refuse (never overwritten)", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-jr-"));
    tmp.push(dir);
    const roots = hubRoots(dir);
    mkdirSync(join(dir, "run"), { recursive: true });
    mkdirSync(roots.kbBase, { recursive: true });
    writeTestPack(dir, { alpha: {} });
    writeFileSync(kbJournalFile(dir), '{"keep":1}');
    expect(() => applyKbCommit(roots, dir, { changes: [create("alpha", ID1)] })).toThrow(/awaiting recovery/);
    expect(readFileSync(kbJournalFile(dir), "utf8")).toBe('{"keep":1}');
  });

  it("rollback does not cut a ledger append made after ours", async () => {
    let fail = false;
    const s = await setup({
      at: (st) => {
        if (!fail || st !== "journal-drop") return;
        appendFileSync(ledgerFile(hubRoots(s.dir)), JSON.stringify({ t: "subscribed", id: "x", at: "2026-01-01 00:00", wolf: "w", canonicalId: "c" }) + "\n");
        throw new Error("injected");
      },
    });
    const before = s.ledger();
    fail = true;
    expect((await s.post({ changes: [create("alpha", ID1)] }, OP)).status).toBe(502);
    expect(existsSync(s.file("alpha", `entries/${ID1}.md`))).toBe(false); // files rolled back
    const after = s.ledger();
    expect(after.length).toBeGreaterThan(before.length);
    expect(after.toString("utf8")).toMatch(/"entry_written"[\s\S]*"subscribed"/); // ours and the later append both stay
    expect(after.toString("utf8").trim().split("\n").pop()).toContain('"subscribed"');
  });

  it("recovery sweeps stale *.tmp-* files of the touched domain", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-tmp-"));
    tmp.push(dir);
    const roots = hubRoots(dir);
    mkdirSync(roots.kbBase, { recursive: true });
    writeTestPack(dir, { alpha: {} });
    expect(() =>
      applyKbCommit(
        roots,
        dir,
        { changes: [create("alpha", ID1)] },
        {
          crash: true,
          at: (st) => {
            if (st === "ledger") throw new Error("crash");
          },
        },
      ),
    ).toThrow();
    const stale = join(roots.kbBase, "domains/alpha/entries", `${ID2}.md.tmp-123-deadbeef`);
    writeFileSync(stale, "partial");
    expect(recoverKbCommit(roots, dir)).toBe(true);
    expect(existsSync(stale)).toBe(false);
  });

  it("lock takeover: a live lock that slips in between judging and moving is put back, not deleted", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-race-"));
    tmp.push(dir);
    mkdirSync(join(dir, "run"), { recursive: true });
    const lock = join(dir, "run", "kb-writer.lock");
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    const live = JSON.stringify({ pid: process.pid, startedAt: "live" });
    expect(() =>
      acquireKbWriterLock(dir, process.pid, {
        afterJudgedStale: () => {
          writeFileSync(`${lock}.new`, live);
          renameSync(`${lock}.new`, lock); // another contender took the stale lock over first
        },
      }),
    ).toThrow(/already has a writer/);
    expect(readFileSync(lock, "utf8")).toBe(live);
  });

  it("a failed start releases both locks: an immediate same-process restart succeeds", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-start-"));
    tmp.push(dir);
    const blocker = netServer();
    await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", () => r()));
    const port = (blocker.address() as { port: number }).port;
    await expect(createHubServer({ dataDir: dir, port })).rejects.toThrow();
    blocker.close();
    expect(existsSync(join(dir, "run", "kb-writer.lock"))).toBe(false);
    const hub = await createHubServer({ dataDir: dir });
    servers.push(hub);
  });

  const bare = (name: string) => {
    const dir = mkdtempSync(join(tmpdir(), `hubd-kb-${name}-`));
    tmp.push(dir);
    const roots = hubRoots(dir);
    mkdirSync(roots.kbBase, { recursive: true });
    mkdirSync(join(dir, "run"), { recursive: true });
    writeTestPack(dir, { alpha: {} });
    return { dir, roots };
  };
  const crashAt = (st: string) => ({
    crash: true,
    at: (x: string) => {
      if (x === st) throw new Error("crash");
    },
  });

  it("an unparseable journal is never deleted: start fails naming it, bytes unchanged, lock released", async () => {
    const { dir } = bare("garbage");
    writeFileSync(kbJournalFile(dir), "{not json");
    await expect(createHubServer({ dataDir: dir })).rejects.toThrow(/kb-commit\.journal\.json is unparseable.*half-applied.*by hand/s);
    expect(readFileSync(kbJournalFile(dir), "utf8")).toBe("{not json");
    expect(existsSync(join(dir, "run", "kb-writer.lock"))).toBe(false);
    expect(existsSync(join(dir, "run", "kb-writer.lock.takeover"))).toBe(false);
  });

  it("a torn *.tmp-* journal is swept, not treated as corruption", async () => {
    const { dir } = bare("torn");
    const torn = join(dir, "run", "kb-commit.journal.json.tmp-1-deadbeef");
    writeFileSync(torn, "{tor");
    const hub = await createHubServer({ dataDir: dir });
    servers.push(hub);
    expect(existsSync(torn)).toBe(false);
  });

  describe("a tampered journal refuses to start, with no partial recovery", () => {
    const outsideDir = () => {
      const o = mkdtempSync(join(tmpdir(), "hubd-kb-out-"));
      tmp.push(o);
      return o;
    };
    const rels: Record<string, (dir: string) => string> = {
      "a bad domain": () => "kb/base/domains/BAD_DOM/entries/kb-alpha-aaaaaaa.md",
      "a file directly under domains/": () => "kb/base/domains/x.md",
      "a disallowed file kind": () => "kb/base/domains/alpha/work/x.md",
      "a path outside the KB": () => "kb/base/../../etc/x",
      "a symlinked entries dir": (dir) => {
        symlinkSync(outsideDir(), join(dir, "kb/base/domains/alpha/entries"));
        return `kb/base/domains/alpha/entries/${ID2}.md`;
      },
    };
    for (const [name, mk] of Object.entries(rels)) {
      it(name, async () => {
        const { dir, roots } = bare("tamper");
        mkdirSync(join(roots.kbBase, "domains/alpha"), { recursive: true });
        writeFileSync(join(roots.kbBase, "domains/alpha/INDEX.md"), "changed on disk");
        const rel = mk(dir);
        const journal = JSON.stringify({
          v: 1,
          ledgerOffset: 0,
          ledgerAppend: "",
          files: [
            { rel: "kb/base/domains/alpha/INDEX.md", prev: Buffer.from("original").toString("base64") },
            { rel, prev: null },
          ],
        });
        writeFileSync(kbJournalFile(dir), journal);
        await expect(createHubServer({ dataDir: dir })).rejects.toThrow(/journal path/);
        expect(readFileSync(kbJournalFile(dir), "utf8")).toBe(journal);
        expect(readFileSync(join(roots.kbBase, "domains/alpha/INDEX.md"), "utf8")).toBe("changed on disk"); // the valid first file was NOT restored
        expect(existsSync(join(dir, "run", "kb-writer.lock"))).toBe(false);
      });
    }
  });

  it("the journal's ledgerAppend equals the bytes appendLedger actually wrote", () => {
    const { dir, roots } = bare("bytes");
    applyKbCommit(roots, dir, { changes: [create("alpha", ID1)] });
    const base = readFileSync(ledgerFile(roots));
    expect(() =>
      applyKbCommit(
        roots,
        dir,
        { changes: [create("alpha", ID2), update("alpha", ID1, entry("alpha", ID1), entry("alpha", ID1, "v2"))] },
        crashAt("journal-drop"),
      ),
    ).toThrow();
    const j = JSON.parse(readFileSync(kbJournalFile(dir), "utf8")) as { ledgerOffset: number; ledgerAppend: string };
    expect(j.ledgerOffset).toBe(base.length);
    expect(readFileSync(ledgerFile(roots)).subarray(j.ledgerOffset).equals(Buffer.from(j.ledgerAppend, "base64"))).toBe(true);
  });

  it("recovery cuts a partial-prefix ledger append back to the offset", () => {
    const { dir, roots } = bare("prefix");
    applyKbCommit(roots, dir, { changes: [create("alpha", ID1)] });
    const base = readFileSync(ledgerFile(roots));
    expect(() => applyKbCommit(roots, dir, { changes: [create("alpha", ID2)] }, crashAt("journal-drop"))).toThrow();
    const full = readFileSync(ledgerFile(roots));
    writeFileSync(ledgerFile(roots), full.subarray(0, base.length + Math.floor((full.length - base.length) / 2))); // torn append
    expect(recoverKbCommit(roots, dir)).toBe(true);
    expect(readFileSync(ledgerFile(roots)).equals(base)).toBe(true);
    expect(existsSync(join(roots.kbBase, "domains/alpha/entries", `${ID2}.md`))).toBe(false);
  });

  it("recovery interrupted after the files were restored (before the ledger step) completes on re-run", () => {
    const { dir, roots } = bare("midrec");
    const prior = entry("alpha", ID1);
    applyKbCommit(roots, dir, { changes: [create("alpha", ID1, prior)] });
    const snap = () => ({
      f: readFileSync(join(roots.kbBase, "domains/alpha/entries", `${ID1}.md`), "base64"),
      has2: existsSync(join(roots.kbBase, "domains/alpha/entries", `${ID2}.md`)),
      led: readFileSync(ledgerFile(roots), "base64"),
    });
    const before = snap();
    expect(() =>
      applyKbCommit(roots, dir, { changes: [update("alpha", ID1, prior, entry("alpha", ID1, "n")), create("alpha", ID2)] }, crashAt("journal-drop")),
    ).toThrow();
    expect(() =>
      recoverKbCommit(roots, dir, (st) => {
        if (st === "files-restored") throw new Error("crash in recovery");
      }),
    ).toThrow(/crash in recovery/);
    expect(existsSync(kbJournalFile(dir))).toBe(true);
    expect(snap().led).not.toBe(before.led); // ledger step not done yet
    expect(recoverKbCommit(roots, dir)).toBe(true);
    expect(snap()).toEqual(before);
    expect(existsSync(kbJournalFile(dir))).toBe(false);
  });

  it("lock takeover: a third linker that wins after the stale lock is unlinked keeps its lock (no restore, no deletion)", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-third-"));
    tmp.push(dir);
    mkdirSync(join(dir, "run"), { recursive: true });
    const lock = join(dir, "run", "kb-writer.lock");
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    const live = JSON.stringify({ pid: process.pid, startedAt: "third" });
    expect(() => acquireKbWriterLock(dir, process.pid, { afterUnlinked: () => writeFileSync(lock, live, { flag: "wx" }) })).toThrow(
      /already has a writer.*remove .* by hand/s,
    );
    expect(readFileSync(lock, "utf8")).toBe(live);
    expect(existsSync(`${lock}.takeover`)).toBe(false);
    expect(readdirSync(join(dir, "run")).filter((n) => n.includes(".stale."))).toEqual([]);
  });

  it("lock takeover retries are bounded when the lock keeps changing", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-bound-"));
    tmp.push(dir);
    mkdirSync(join(dir, "run"), { recursive: true });
    const lock = join(dir, "run", "kb-writer.lock");
    let n = 0;
    const dead = () => JSON.stringify({ pid: 2 ** 22 + 20000 + ++n });
    writeFileSync(lock, dead());
    expect(() => acquireKbWriterLock(dir, process.pid, { afterJudgedStale: () => writeFileSync(lock, dead()) })).toThrow(
      /cannot take the KB writer lock.*kept changing/,
    );
    expect(n).toBeGreaterThan(2);
    expect(n).toBeLessThan(20);
    // a lock that appears and disappears: still bounded (each pass re-links or errors)
    let m = 0;
    writeFileSync(lock, dead());
    expect(() =>
      acquireKbWriterLock(dir, process.pid, {
        afterJudgedStale: () => {
          rmSync(lock, { force: true });
          writeFileSync(lock, dead());
          m++;
        },
      }),
    ).toThrow(/cannot take/);
    expect(m).toBeLessThan(20);
  });

  it("a dead mutex is cleared only if unchanged: a live mutex swapped in between judging and clearing survives", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-mutex-"));
    tmp.push(dir);
    mkdirSync(join(dir, "run"), { recursive: true });
    const lock = join(dir, "run", "kb-writer.lock");
    const mutex = `${lock}.takeover`;
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    writeFileSync(mutex, JSON.stringify({ pid: 2 ** 22 + 54321, nonce: "dead" }));
    const live = JSON.stringify({ pid: process.pid, nonce: "live-contender" });
    expect(() =>
      acquireKbWriterLock(dir, process.pid, {
        afterMutexJudgedDead: () => {
          rmSync(mutex, { force: true });
          writeFileSync(mutex, live, { flag: "wx" }); // another contender cleared it and took the mutex
        },
      }),
    ).toThrow(/another process is taking over/);
    expect(readFileSync(mutex, "utf8")).toBe(live);
  });

  it("the mutex release only removes our own mutex (a replaced one stays)", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-mrel-"));
    tmp.push(dir);
    mkdirSync(join(dir, "run"), { recursive: true });
    const lock = join(dir, "run", "kb-writer.lock");
    const mutex = `${lock}.takeover`;
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    const other = JSON.stringify({ pid: process.pid, nonce: "someone-else" });
    // while we hold the mutex and have unlinked the stale lock, a foreign file replaces our mutex
    acquireKbWriterLock(dir, process.pid, {
      afterUnlinked: () => {
        rmSync(mutex, { force: true });
        writeFileSync(mutex, other);
      },
    }).release();
    expect(readFileSync(mutex, "utf8")).toBe(other);
  });

  it("an unparseable mutex is not cleared automatically and the error names it", () => {
    const dir = mkdtempSync(join(tmpdir(), "hubd-kb-mbad-"));
    tmp.push(dir);
    mkdirSync(join(dir, "run"), { recursive: true });
    const lock = join(dir, "run", "kb-writer.lock");
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    writeFileSync(`${lock}.takeover`, "garbage");
    expect(() => acquireKbWriterLock(dir)).toThrow(/kb-writer\.lock\.takeover.*by hand/s);
    expect(readFileSync(`${lock}.takeover`, "utf8")).toBe("garbage");
  });
});
