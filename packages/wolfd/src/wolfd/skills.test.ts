/** /v1/wolves/:name/skills: the wolf's own skills over HTTP. */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedEngine } from "./testing/scripted-engine.js";
import { WolfServer } from "./server.js";

const dirs: string[] = [];
const servers: WolfServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "wolfd-skills-"));
  dirs.push(d);
  return d;
};
const md = (description: string, body = "Do it.") => `---\ndescription: ${description}\n---\n${body}\n`;
const seed = (den: string, id: string, text: string) => {
  mkdirSync(join(den, "skills", id), { recursive: true });
  writeFileSync(join(den, "skills", id, "SKILL.md"), text);
};

async function boot() {
  const den = tmp();
  const s = new WolfServer({ name: "w", den, conversation: new ScriptedEngine({ delayMs: 1, id: "900" }) });
  servers.push(s);
  await s.attach();
  const url = `${await s.listen()}/v1/wolves/w/skills`;
  return { den, url };
}
const send = async (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: await res.json() };
};
const create = (url: string, id: string, text: string) => send(`${url}/${id}`, "PUT", { text }, { "If-None-Match": "*" });
/** fetch normalises dot segments away; this sends the path as written. */
const rawStatus = (base: string, path: string) =>
  new Promise<number>((resolve, reject) => {
    const u = new URL(base);
    request({ host: u.hostname, port: u.port, path, method: "PUT", headers: { "if-none-match": "*" } }, (r) => {
      r.resume();
      resolve(r.statusCode!);
    })
      .on("error", reject)
      .end(JSON.stringify({ text: md("d") }));
  });

describe("wolfd /skills", () => {
  it("creates, lists, reads, edits and deletes a skill, storing the text verbatim", async () => {
    const { url, den } = await boot();
    expect((await send(url, "GET")).body).toEqual({ skills: [] });
    const text = "---\nname: Notes\ndescription: Write notes\ncustom: kept\n---\nBody\n";
    const made = await create(url, "notes", text);
    expect(made).toMatchObject({ status: 200, body: { id: "notes", name: "Notes", description: "Write notes", source: "wolf", text } });
    expect(readFileSync(join(den, "skills", "notes", "SKILL.md"), "utf8")).toBe(text);
    const { text: _t, ...summary } = made.body;
    expect((await send(url, "GET")).body).toEqual({ skills: [summary] });
    const edited = await send(`${url}/notes`, "PUT", { text: md("Better") }, { "If-Match": made.body.etag });
    expect(edited.body).toMatchObject({ description: "Better", name: "notes" });
    expect((await send(`${url}/notes`, "GET")).body).toEqual(edited.body);
    expect(await send(`${url}/notes`, "DELETE", undefined, { "If-Match": edited.body.etag })).toEqual({ status: 200, body: { deleted: "notes" } });
    expect(existsSync(join(den, "skills", "notes"))).toBe(false);
  });

  it("refuses a create over an existing skill, and writes with a missing or stale tag", async () => {
    const { url } = await boot();
    const made = await create(url, "notes", md("one"));
    expect(await create(url, "notes", md("two"))).toMatchObject({ status: 409, body: { error: { code: "conflict" } } });
    for (const method of ["PUT", "DELETE"]) {
      const body = method === "PUT" ? { text: md("two") } : undefined;
      expect(await send(`${url}/notes`, method, body), method).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
      expect(await send(`${url}/notes`, method, body, { "If-Match": "old" }), method).toMatchObject({
        status: 412,
        body: { error: { code: "precondition_failed" } },
      });
      expect(await send(`${url}/absent`, method, body, { "If-Match": "old" }), method).toMatchObject({ status: 404 });
    }
    expect((await send(`${url}/notes`, "GET")).body.etag).toBe(made.body.etag);
  });

  it("refuses bad ids and traversal before touching the disk", async () => {
    const { url, den } = await boot();
    for (const id of ["Bad", "a.b", "%2e%2e%2fx", "x".repeat(49)]) expect((await create(url, id, md("d"))).status, id).toBe(400);
    for (const path of ["..", "%2e%2e"]) expect(await rawStatus(url, `/v1/wolves/w/skills/${path}`), path).not.toBe(200);
    expect(existsSync(join(den, "skills"))).toBe(false);
    expect(existsSync(join(den, "SKILL.md"))).toBe(false);
  });

  it("refuses invalid and oversized text", async () => {
    const { url, den } = await boot();
    expect(await create(url, "a", "no frontmatter")).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
    expect(await create(url, "a", md("d", "a".repeat(65536)))).toMatchObject({ status: 413, body: { error: { code: "too_large" } } });
    expect(await create(url, "a", md("d", "a".repeat(500_000)))).toMatchObject({ status: 413 });
    expect(existsSync(join(den, "skills"))).toBe(false);
  });

  it("refuses a symlinked skill folder or SKILL.md and leaves the target alone", async () => {
    const { url, den } = await boot();
    const outside = tmp();
    writeFileSync(join(outside, "SKILL.md"), md("outside"));
    mkdirSync(join(den, "skills", "file-link"), { recursive: true });
    symlinkSync(join(outside, "SKILL.md"), join(den, "skills", "file-link", "SKILL.md"));
    symlinkSync(outside, join(den, "skills", "dir-link"));
    expect((await send(url, "GET")).body).toEqual({ skills: [] });
    for (const id of ["file-link", "dir-link"]) {
      expect((await send(`${url}/${id}`, "GET")).status, id).toBe(403);
      expect((await create(url, id, md("mine"))).status, id).toBe(403);
      expect((await send(`${url}/${id}`, "PUT", { text: md("mine") }, { "If-Match": "x" })).status, id).toBe(403);
      expect((await send(`${url}/${id}`, "DELETE", undefined, { "If-Match": "x" })).status, id).toBe(403);
    }
    expect(readFileSync(join(outside, "SKILL.md"), "utf8")).toBe(md("outside"));
    expect(lstatSync(join(den, "skills", "file-link", "SKILL.md")).isSymbolicLink()).toBe(true);
  });

  it("lists a folder whose name is not an id as read-only", async () => {
    const { url, den } = await boot();
    seed(den, "Old_Skill", md("still here"));
    expect((await send(url, "GET")).body.skills).toMatchObject([{ id: "Old_Skill", description: "still here", readOnly: true }]);
    expect((await send(`${url}/Old_Skill`, "DELETE", undefined, { "If-Match": "x" })).status).toBe(400);
  });

  it("deletes only SKILL.md when the folder holds other files", async () => {
    const { url, den } = await boot();
    const made = await create(url, "notes", md("d"));
    writeFileSync(join(den, "skills", "notes", "helper.sh"), "x");
    await send(`${url}/notes`, "DELETE", undefined, { "If-Match": made.body.etag });
    expect(readdirSync(join(den, "skills", "notes"))).toEqual(["helper.sh"]);
  });
});
