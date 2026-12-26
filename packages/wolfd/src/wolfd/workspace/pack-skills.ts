/**
 * The pack-wide skills as wolfd holds them: fetched from the hub and written under `<den>/cache/pack-skills/<id>/SKILL.md`,
 * because the model reads a skill by path. The files are the cache: a hub outage leaves them as they are.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SkillIdSchema } from "@wolfpack/protocol";
import { packSkillsCacheDir } from "../context/context.js";

/** The one SDK call this needs: `client.pack.skillsList({query:{text:"1"}})`. */
export interface PackSkillsClient {
  pack: {
    skillsList(args: { query: { text: "1" } }, opts?: { signal?: AbortSignal }): Promise<{ skills: { name: string; deleted: boolean; text?: string }[] }>;
  };
}

export class PackSkills {
  private dirty = false;
  private warned = false;
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly opts: { client: PackSkillsClient; den: string; log?: (line: string) => void; timeoutMs?: number }) {}

  isDirty(): boolean {
    return this.dirty;
  }

  onChanged(): void {
    this.dirty = true;
  }

  /** Never rejects. Refreshes run one after another, so an older answer never lands on top of a newer one. */
  refresh(): Promise<void> {
    this.running = this.running.then(() => this.fetch());
    return this.running;
  }

  private async fetch(): Promise<void> {
    const dir = packSkillsCacheDir(this.opts.den);
    this.dirty = false;
    try {
      const signal = AbortSignal.timeout(this.opts.timeoutMs ?? 5000);
      const { skills } = await this.opts.client.pack.skillsList({ query: { text: "1" } }, { signal });
      this.replace(
        dir,
        new Map(skills.flatMap((s) => (!s.deleted && s.text !== undefined && SkillIdSchema.safeParse(s.name).success ? [[s.name, s.text] as const] : []))),
      );
      this.warned = false;
    } catch (err) {
      // A hub older than pack skills has no such route: the pack has none.
      if ((err as { code?: string } | null)?.code === "not_found") rmSync(dir, { recursive: true, force: true });
      else if (!this.warned && !statSync(dir, { throwIfNoEntry: false })) {
        this.warned = true;
        this.opts.log?.(`warn: pack skills unavailable from the hub and no cache (${err instanceof Error ? err.message : String(err)})`);
      }
    }
  }

  /** Each file is renamed into place, so a reader sees the old text or the new, never part of one. */
  private replace(dir: string, skills: Map<string, string>): void {
    mkdirSync(dir, { recursive: true });
    for (const [id, text] of skills) {
      const file = join(dir, id, "SKILL.md");
      try {
        if (readFileSync(file, "utf8") === text) continue;
      } catch {
        /* new skill */
      }
      mkdirSync(join(dir, id), { recursive: true });
      writeFileSync(`${file}.tmp`, text);
      renameSync(`${file}.tmp`, file);
    }
    for (const id of readdirSync(dir)) if (!skills.has(id)) rmSync(join(dir, id), { recursive: true, force: true });
  }
}
