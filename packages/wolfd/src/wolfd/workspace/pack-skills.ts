/**
 * The pack-wide skills as wolfd holds them: fetched from the hub and written under `<den>/cache/pack-skills/<id>/SKILL.md`,
 * because the model reads a skill by path. The files are the cache: a hub outage leaves them as they are.
 */
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SkillIdSchema } from "@wolfpack/protocol";
import { packSkillsCacheDir } from "../context/context.js";

/** The one SDK call this needs: `client.pack.skillsList({query:{text:"1"}})`. */
export interface PackSkillsClient {
  pack: {
    skillsList(args: { query: { text: "1" } }, opts?: { signal?: AbortSignal }): Promise<{ skills: { name: string; deleted: boolean; text?: string }[] }>;
  };
}

const lstat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** Removes a link or a file standing where a folder belongs: the link itself, never what it points at. */
function unlinkNonDirectory(path: string): void {
  const stat = lstat(path);
  if (stat && !stat.isDirectory()) unlinkSync(path);
}

export class PackSkills {
  /** Changes heard of, and how many of them the cache has: behind means dirty, also while the fetch is still out. */
  private changes = 0;
  private applied = 0;
  /** A refresh that has not started: whoever asks meanwhile gets this one, so a burst of events costs one more fetch. */
  private queued: Promise<void> | undefined;
  /** The warnings already logged; a good refresh forgets them. */
  private readonly warned = new Set<string>();
  private running: Promise<void> = Promise.resolve();
  /** The fetch that is out, and how many changes it was asked with. */
  private out: { seen: number; result: Promise<void> } | undefined;
  private closed = false;

  constructor(private readonly opts: { client: PackSkillsClient; den: string; log?: (line: string) => void; timeoutMs?: number }) {}

  isDirty(): boolean {
    return this.changes > this.applied;
  }

  /** Fetches at once: a running thread reads the files by path. A failed fetch leaves the cache dirty for the next turn. */
  onChanged(): void {
    this.changes++;
    void this.refresh();
  }

  close(): void {
    this.closed = true;
  }

  /** Never rejects. Refreshes run one after another, so an older answer never lands on top of a newer one. */
  refresh(): Promise<void> {
    if (this.queued) return this.queued;
    if (this.out && this.out.seen >= this.changes) return this.out.result;
    this.queued = this.running.then(() => {
      this.queued = undefined;
      // Caught here: a caller that joins the running fetch gets this promise too.
      const result: Promise<void> = this.fetch()
        .catch((err: unknown) => this.warn("write", "pack skills cache not refreshed", err))
        .finally(() => (this.out = undefined));
      this.out = { seen: this.changes, result };
      return result;
    });
    this.running = this.queued;
    return this.running;
  }

  private warn(kind: "hub" | "link" | "write" | `skill:${string}`, message: string, err?: unknown): void {
    if (this.warned.has(kind)) return;
    this.warned.add(kind);
    try {
      this.opts.log?.(`warn: ${message}${err === undefined ? "" : ` (${err instanceof Error ? err.message : String(err)})`}`);
    } catch {
      /* a failing log must not fail the refresh */
    }
  }

  private async fetch(): Promise<void> {
    const dir = packSkillsCacheDir(this.opts.den);
    const seen = this.changes;
    let skills: Map<string, string> | undefined;
    try {
      const signal = AbortSignal.timeout(this.opts.timeoutMs ?? 5000);
      const res = await this.opts.client.pack.skillsList({ query: { text: "1" } }, { signal });
      skills = new Map(
        res.skills.flatMap((s) => (!s.deleted && s.text !== undefined && SkillIdSchema.safeParse(s.name).success ? [[s.name, s.text] as const] : [])),
      );
    } catch (err) {
      // A hub older than pack skills has no such route: the pack has none, so `skills` stays unset and the cache goes.
      if ((err as { code?: string } | null)?.code !== "not_found") {
        if (!statSync(dir, { throwIfNoEntry: false })) this.warn("hub", "pack skills unavailable from the hub and no cache", err);
        return;
      }
    }
    if (this.closed) return;
    // Writing or removing through a linked cache/ would touch whatever it points at.
    if (lstat(dirname(dir))?.isSymbolicLink()) return this.warn("link", "pack skills not refreshed: the den's cache folder is a symlink");
    unlinkNonDirectory(dir);
    if (skills) this.replace(dir, skills);
    else rmSync(dir, { recursive: true, force: true });
    this.applied = seen;
    for (const kind of ["hub", "link", "write"]) this.warned.delete(kind);
  }

  /** Each file is renamed into place, so a reader sees the old text or the new, never part of one. */
  private replace(dir: string, skills: Map<string, string>): void {
    mkdirSync(dir, { recursive: true });
    for (const [id, text] of skills) this.attempt(id, () => this.put(join(dir, id), text));
    for (const id of readdirSync(dir))
      if (!skills.has(id))
        this.attempt(id, () => {
          unlinkNonDirectory(join(dir, id));
          rmSync(join(dir, id), { recursive: true, force: true });
        });
  }

  /** One skill that cannot be written or removed does not stop the others; it is logged once until it succeeds. */
  private attempt(id: string, change: () => void): void {
    try {
      change();
      this.warned.delete(`skill:${id}`);
    } catch (err) {
      this.warn(`skill:${id}`, `pack skill "${id}" not refreshed`, err);
    }
  }

  private put(folder: string, text: string): void {
    const file = join(folder, "SKILL.md");
    unlinkNonDirectory(folder);
    if (lstat(file)?.isFile() && readFileSync(file, "utf8") === text) return;
    mkdirSync(folder, { recursive: true });
    const tmp = join(folder, `.SKILL.md.${randomUUID()}.tmp`);
    try {
      writeFileSync(tmp, text, { flag: "wx" });
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
}
