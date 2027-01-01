/**
 * /v1/wolves/:name/skills: the wolf's own `<den>/skills/<id>/SKILL.md` (work-wolfpack-1bFhZVj); the list also shows the
 * cached pack skills (source "pack"). Create is PUT with
 * `If-None-Match: *` (existing: 409); edit and delete need `If-Match: <etag>` (missing: 400; stale: 412). Ids are
 * validated before a path is built (a read also takes an existing folder's exact name). A symlinked folder or SKILL.md is
 * listed `readOnly` and never served or written by id; a symlinked skills root is readable but refuses writes. This
 * guards the API, not the disk.
 */
import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promptEtag } from "@wolfpack/agents";
import {
  PutSkillBodySchema,
  SKILL_MAX_BYTES,
  SkillIdSchema,
  SkillReadIdSchema,
  isTypedOnlySkill,
  parseSkillFrontmatter,
  validateSkillText,
  type SkillView,
} from "@wolfpack/protocol";
import { effectiveSkills, loadSkills, packSkillsCacheDir } from "../context/context.js";
import { HttpError } from "../http-error.js";
import type { RouteCtx, RouteDef } from "./router.js";

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** The folder names under `<den>/skills`, links included: the only names a read accepts beyond slugs. */
function folders(den: string): string[] {
  try {
    return readdirSync(join(den, "skills"), { withFileTypes: true })
      .filter((d) => d.isDirectory() || d.isSymbolicLink())
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

const linkedRoot = (den: string) => lstat(join(den, "skills"))?.isSymbolicLink() === true;
const writable = (den: string, id: string) => SkillIdSchema.safeParse(id).success && !linkedRoot(den);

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
  const typed = isTypedOnlySkill(text) ? { typedOnly: true as const } : {};
  return { id, name: fm.name || id, description: fm.description ?? "", source: "wolf", etag: promptEtag(text), ...typed, text };
}

const tooBig = (file: string) => statSync(file).size > SKILL_MAX_BYTES;

/** The own skills; `overridden` on one that is not loaded (a symlinked folder) while a pack skill of its id or name is. */
function list(den: string) {
  const effective = effectiveSkills(den);
  const loaded = new Set(effective.flatMap((s) => (s.source === "wolf" ? [s.id] : [])));
  const pack = new Set(effective.flatMap((s) => (s.source === "pack" ? [s.id, s.name] : [])));
  return folders(den).flatMap((id) => {
    const dir = join(den, "skills", id);
    const file = join(dir, "SKILL.md");
    let content: string;
    try {
      if (!statSync(file).isFile()) return [];
      content = readFileSync(file, "utf8");
    } catch {
      return []; // no SKILL.md, or a dangling link
    }
    const { text: _text, ...summary } = view(id, content);
    const linked = lstat(dir)?.isSymbolicLink() || lstat(file)?.isSymbolicLink();
    const overridden = !loaded.has(id) && (pack.has(id) || pack.has(summary.name));
    // A linked SKILL.md is followed when skills are loaded; a linked folder is not.
    const notLoaded = !loaded.has(id) || tooBig(file);
    return [
      {
        ...summary,
        ...(!linked && writable(den, id) ? {} : { readOnly: true as const }),
        ...(overridden ? { overridden: true as const } : {}),
        ...(notLoaded ? { notLoaded: true as const } : {}),
      },
    ];
  });
}

/** The cached pack skills, read-only here (no write route reaches them); `overridden` when an own or earlier pack skill hides one. */
function packList(den: string) {
  const used = new Set(effectiveSkills(den).flatMap((s) => (s.source === "pack" ? [s.id] : [])));
  const root = packSkillsCacheDir(den);
  return (lstat(root) ? readdirSync(root).sort() : []).flatMap((id) => {
    const file = join(root, id, "SKILL.md");
    if (!lstat(file)?.isFile()) return [];
    const { text: _text, ...summary } = view(id, readFileSync(file, "utf8"));
    return [
      { ...summary, source: "pack" as const, ...(used.has(id) ? {} : { overridden: true as const }), ...(tooBig(file) ? { notLoaded: true as const } : {}) },
    ];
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
  const old = lstat(file);
  try {
    writeFileSync(tmp, text, { flag: "wx" });
    if (old) chmodSync(tmp, old.mode & 0o7777); // an edit keeps the file's mode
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
  if (c.params.id === undefined) return c.json(200, { skills: [...list(den), ...packList(den)] });
  const method = c.req.method;
  const parsed = (method === "GET" ? SkillReadIdSchema : SkillIdSchema).safeParse(c.params.id);
  if (!parsed.success) throw new HttpError("invalid_request", `skill id ${parsed.error.issues[0]!.message}`);
  const id = parsed.data;
  // The body is read first: from the checks below to the write nothing awaits, so no other request can slip in between.
  const text = method === "PUT" ? await readText(c) : undefined;
  if (method !== "GET" && linkedRoot(den)) throw new HttpError("forbidden", "the skills folder is a symlink: skills are read-only");
  const ifMatch = header(c, "if-match");
  const create = method === "PUT" && header(c, "if-none-match") === "*" && ifMatch === undefined;
  // The listing decides, not the disk (a case-insensitive one opens `Notes` for `notes`): an existing folder is reached by its exact name only.
  const names = folders(den);
  if (!names.includes(id)) {
    const twin = names.find((n) => n.toLowerCase() === id.toLowerCase());
    if (twin !== undefined && create) throw new HttpError("conflict", `skill "${id}" differs only by case from the folder "${twin}"`);
    if (twin !== undefined || !SkillIdSchema.safeParse(id).success) throw new HttpError("not_found", `unknown skill "${id}"`);
  }
  const { dir, file, exists } = locate(den, id);
  if (method === "GET") {
    if (!exists) throw new HttpError("not_found", `unknown skill "${id}"`);
    return c.json(200, { ...view(id, readFileSync(file, "utf8")), ...(writable(den, id) ? {} : { readOnly: true }) });
  }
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
