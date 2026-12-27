/** F7-5: Record caps come from the workspace settings (per-kind override), and the Record dedupes on ids, over HTTP. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHubServer, type HubServer } from "../server.js";
import { OP, seedTokens } from "../testing/tokens.js";
import { FIXTURE_DOMAIN, seedFixture } from "../testing/fixture.js";

const tmp: string[] = [];
const servers: HubServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
  while (tmp.length) rmSync(tmp.pop()!, { recursive: true, force: true });
});

async function rig() {
  const dir = mkdtempSync(join(tmpdir(), "hubd-caps-"));
  tmp.push(dir);
  const seeded = seedFixture(dir);
  seedTokens(dir, ["h1"]);
  const hub = await createHubServer({ dataDir: dir });
  servers.push(hub);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(hub.url + path, { method, headers: { "Content-Type": "application/json", ...OP }, body: body === undefined ? undefined : JSON.stringify(body) });
  await call("POST", "/v1/workspaces", { name: FIXTURE_DOMAIN });
  const setRecord = (record: unknown) => call("PATCH", `/v1/workspaces/${FIXTURE_DOMAIN}`, { settings: { record } });
  let n = 0; // the wire needs at least one id per line
  const line = (text: string, ids: string[] = [`id${n++}`]) => ({ at: "2026-12-01T10:00:00Z", src: "ranger", kind: "change", text, ids });
  const append = (id: string, lines: unknown[]) => call("POST", `/v1/work/${id}/record`, { lines });
  const etag = async (id: string) => ((await (await call("GET", `/v1/work/${id}`)).json()) as { etag: string }).etag;
  return { dir, hub, seeded, call, setRecord, line, append, etag };
}

describe("Record caps from workspace settings", () => {
  it("a workspace totalMax and a per-kind override decide when the Record is full (409 log_full)", async () => {
    const r = await rig();
    const task = r.seeded.tasks[0]!;
    const feature = r.seeded.feature.id;
    // Defaults: a 700-character line pair fits a task and a feature.
    const first = await r.append(task, [r.line("a".repeat(200)), r.line("b".repeat(200))]);
    if (first.status !== 200) throw new Error(await first.text());
    const set = await r.setRecord({ totalMax: 600, kinds: { feature: { totalMax: 5000 } } });
    if (set.status !== 200) throw new Error(await set.text());
    // Older lines now fold to make room, so only new lines that alone pass the cap are refused.
    expect((await r.append(task, [r.line("c".repeat(100)), r.line("d".repeat(100))])).status).toBe(200);
    const full = await r.append(
      task,
      ["1", "2", "3", "4"].map((n) => r.line(n.repeat(200))),
    );
    expect(full.status).toBe(409);
    expect(((await full.json()) as { error: { details?: { code?: string } } }).error.details?.code).toBe("log_full");
    expect((await r.append(feature, [r.line("e".repeat(200)), r.line("f".repeat(200)), r.line("g".repeat(200))])).status).toBe(200);
  });

  it("a fold archives exactly the dropped bullets in <opsRoot>/record-archive/<work-id>.md (work-wolfpack-9UtZoUZ)", async () => {
    const r = await rig();
    const task = r.seeded.tasks[0]!;
    expect((await r.setRecord({ totalMax: 600 })).status).toBe(200);
    expect((await r.append(task, [r.line("first-" + "a".repeat(190)), r.line("second-" + "b".repeat(190))])).status).toBe(200);
    expect((await r.append(task, [r.line("third-" + "c".repeat(90)), r.line("fourth-" + "d".repeat(90))])).status).toBe(200);
    const archive = readFileSync(join(r.dir, "kb", "ops", "record-archive", `${task}.md`), "utf-8");
    expect(archive).toContain("first-" + "a".repeat(190));
    expect(archive).not.toContain("second-"); // kept verbatim in the Record, so not archived
    expect(archive).toMatch(/^<!-- folded \d{4}-\d\d-\d\dT/);
    expect(archive).not.toContain("third-");
    const body = ((await (await r.call("GET", `/v1/work/${task}`)).json()) as { body: string }).body;
    expect(body).toContain("- Earlier: ");
    expect(body).not.toContain("a".repeat(190)); // the oldest line is folded away, the newest stay verbatim
    expect(body).toContain("second-" + "b".repeat(190));
    expect(body).toContain("fourth-" + "d".repeat(90));
  });

  it("a failed archive write aborts the append: refused, Record unchanged (work-wolfpack-9UtZoUZ)", async () => {
    const r = await rig();
    const task = r.seeded.tasks[0]!;
    expect((await r.setRecord({ totalMax: 600 })).status).toBe(200);
    expect((await r.append(task, [r.line("first-" + "a".repeat(190)), r.line("second-" + "b".repeat(190))])).status).toBe(200);
    mkdirSync(join(r.dir, "kb", "ops"), { recursive: true });
    writeFileSync(join(r.dir, "kb", "ops", "record-archive"), "not a directory"); // appendInDir's mkdir fails
    const before = ((await (await r.call("GET", `/v1/work/${task}`)).json()) as { body: string }).body;
    const res = await r.append(task, [r.line("third-" + "c".repeat(190)), r.line("fourth-" + "d".repeat(90))]);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("kb_unavailable");
    const after = ((await (await r.call("GET", `/v1/work/${task}`)).json()) as { body: string }).body;
    expect(after).toBe(before);
  });

  it("a batch that fails after a fold archived leaves the Record unchanged and only a harmless stray archive block", async () => {
    const r = await rig();
    const task = r.seeded.tasks[0]!;
    expect((await r.setRecord({ totalMax: 600 })).status).toBe(200);
    expect((await r.append(task, [r.line("first-" + "a".repeat(190)), r.line("second-" + "b".repeat(190))])).status).toBe(200);
    const before = ((await (await r.call("GET", `/v1/work/${task}`)).json()) as { body: string }).body;
    const ok = [r.line("third-" + "c".repeat(190)), r.line("fourth-" + "d".repeat(90))];
    const tooBig = Array.from({ length: 4 }, (_, i) => r.line(String(i).repeat(200)));
    const res = await r.call("PATCH", `/v1/work/${task}`, {
      ops: [
        { op: "recordAppend", lines: ok },
        { op: "recordAppend", lines: tooBig },
      ],
    });
    expect(res.status).toBe(409);
    const after = ((await (await r.call("GET", `/v1/work/${task}`)).json()) as { body: string }).body;
    expect(after).toBe(before);
    // The fold of the first op was archived before the failure: a stray block of lines that were never dropped; graduation dedupes it against the Record.
    expect(readFileSync(join(r.dir, "kb", "ops", "record-archive", `${task}.md`), "utf-8")).toContain("first-");
  });

  it("lineMax and linesPerCall come from the setting too", async () => {
    const r = await rig();
    const task = r.seeded.tasks[0]!;
    expect((await r.setRecord({ lineMax: 50, linesPerCall: 2 })).status).toBe(200);
    expect((await r.append(task, [r.line("x".repeat(60))])).status).toBe(400);
    expect((await r.append(task, [r.line("1"), r.line("2"), r.line("3")])).status).toBe(400);
    expect((await r.append(task, [r.line("1"), r.line("2")])).status).toBe(200);
  });

  it("a note longer than lineMax is refused naming the limit, never clipped (work-wolfpack-Q1w21i6)", async () => {
    const r = await rig();
    const task = r.seeded.tasks[0]!;
    expect((await r.setRecord({ lineMax: 50 })).status).toBe(200);
    const long = await r.call("PATCH", `/v1/work/${task}`, { note: "w".repeat(60) });
    expect(long.status).toBe(400);
    expect(await long.text()).toContain("at most 50 characters");
    expect((await r.call("PATCH", `/v1/work/${task}`, { note: "w".repeat(40) })).status).toBe(200);
  });
});

describe("Record dedupe and revision", () => {
  it("a line is skipped only when ALL its ids are in the Record; a new append bumps the revision, a replay does not", async () => {
    const r = await rig();
    const task = r.seeded.tasks[0]!;
    const rev = async () => Number((await r.etag(task)).replace(/"/g, "").split(".")[1]);
    const first = (await (await r.append(task, [r.line("from a and b", ["a", "b"])])).json()) as { added: number };
    expect(first.added).toBe(1);
    const r1 = await rev();
    const replay = (await (await r.append(task, [r.line("again", ["a", "b"])])).json()) as { added: number };
    expect(replay.added).toBe(0);
    expect(await rev()).toBe(r1);
    const partial = (await (await r.append(task, [r.line("a plus new c", ["a", "c"])])).json()) as { added: number };
    expect(partial.added).toBe(1);
    expect(await rev()).toBe(r1 + 1);
  });
});
