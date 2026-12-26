/**
 * /v1/wolves/:name/skills: the wolf's own `<den>/skills/<id>/SKILL.md` (work-wolfpack-1bFhZVj). Create is PUT with
 * `If-None-Match: *` (existing: 409); edit and delete need `If-Match: <etag>` (missing: 400; stale: 412). Ids are
 * validated before a path is built and symlinks are refused. This guards the API, not the disk.
 */
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promptEtag } from "@wolfpack/agents";
import { PutSkillBodySchema, SKILL_MAX_BYTES, SkillIdSchema, parseSkillFrontmatter, validateSkillText, type SkillView } from "@wolfpack/protocol";
import { loadSkills } from "../context/context.js";
import { HttpError } from "../http-error.js";
import type { RouteCtx, RouteDef } from "./router.js";

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** The skill's folder and file; 403 when either is a symlink or the wrong kind. `exists` says whether SKILL.md is there. */
function locate(den: string, id: string): { dir: string; file: string; exists: boolean } {
  const dir = join(den, "skills", id);
  const file = join(dir, "SKILL.md");
  const d = lstat(dir);
  if (d && !d.isDirectory()) throw new HttpError("forbidden", `skill "${id}": the folder is a symlink or not a directory`);
  const f = d ? lstat(file) : undefined;
  if (f && !f.isFile()) throw new HttpError("forbidden", `skill "${id}": SKILL.md is a symlink or not a file`);
  return { dir, file, exists: f !== undefined };
}

function view(id: string, text: string): SkillView {
  const fm = parseSkillFrontmatter(text);
  return { id, name: fm.name || id, description: fm.description ?? "", source: "wolf", etag: promptEtag(text), text };
}

function list(den: string) {
  return loadSkills(den).flatMap(({ path }) => {
    const id = path.split(/[\\/]/).at(-2)!;
    if (!lstat(path)?.isFile()) return [];
    const { text, ...summary } = view(id, readFileSync(path, "utf8"));
    return [{ ...summary, ...(SkillIdSchema.safeParse(id).success ? {} : { readOnly: true as const }) }];
  });
}

async function readText(c: RouteCtx): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of c.req) {
    size += (chunk as Buffer).length;
    // JSON escaping can inflate the text, so allow the cap times six plus slack; the exact cap is checked on the decoded text.
    if (size > SKILL_MAX_BYTES * 6 + 1024) throw new HttpError("too_large", `skill text is over ${SKILL_MAX_BYTES} bytes`, size);
    chunks.push(chunk as Buffer);
  }
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    body = undefined;
  }
  const parsed = PutSkillBodySchema.safeParse(body);
  if (!parsed.success) throw new HttpError("invalid_request", "body must be {text: string}");
  return parsed.data.text;
}

function write(dir: string, file: string, text: string): void {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.SKILL.md.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, text, { flag: "wx" });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

const header = (c: RouteCtx, name: "if-match" | "if-none-match") => {
  const v = c.req.headers[name];
  return typeof v === "string" ? v.replace(/^"|"$/g, "") : undefined;
};

async function skill(c: RouteCtx): Promise<void> {
  const den = c.svc.opts.den;
  if (!den) throw new HttpError("not_found", "this wolf has no den for skills");
  if (c.params.id === undefined) return c.json(200, { skills: list(den) });
  const parsed = SkillIdSchema.safeParse(c.params.id);
  if (!parsed.success) throw new HttpError("invalid_request", `skill id ${parsed.error.issues[0]!.message}`);
  const id = parsed.data;
  const method = c.req.method;
  // The body is read first: from the checks below to the write nothing awaits, so no other request can slip in between.
  const text = method === "PUT" ? await readText(c) : undefined;
  const { dir, file, exists } = locate(den, id);
  if (method === "GET") {
    if (!exists) throw new HttpError("not_found", `unknown skill "${id}"`);
    return c.json(200, view(id, readFileSync(file, "utf8")));
  }
  const ifMatch = header(c, "if-match");
  const create = method === "PUT" && header(c, "if-none-match") === "*" && ifMatch === undefined;
  if (create) {
    if (exists) throw new HttpError("conflict", `skill "${id}" already exists`);
  } else {
    if (ifMatch === undefined) throw new HttpError("invalid_request", "send If-Match with the etag of the skill you loaded (or If-None-Match: * to create)");
    if (!exists) throw new HttpError("not_found", `unknown skill "${id}"`);
    if (promptEtag(readFileSync(file, "utf8")) !== ifMatch) throw new HttpError("precondition_failed", `skill "${id}" changed since you loaded it`);
  }
  if (text === undefined) {
    rmSync(file);
    if (readdirSync(dir).length === 0) rmdirSync(dir);
    return c.json(200, { deleted: id });
  }
  const check = validateSkillText(id, text);
  if (!check.ok) throw new HttpError(check.reason === "too_large" ? "too_large" : "invalid_request", check.message);
  write(dir, file, text);
  return c.json(200, view(id, text));
}

export function skillsRoutes(): RouteDef[] {
  return [
    { key: "GET /v1/wolves/:name/skills", wolfScoped: true, handler: skill },
    { key: "GET /v1/wolves/:name/skills/:id", wolfScoped: true, handler: skill },
    { key: "PUT /v1/wolves/:name/skills/:id", wolfScoped: true, handler: skill },
    { key: "DELETE /v1/wolves/:name/skills/:id", wolfScoped: true, handler: skill },
  ];
}
