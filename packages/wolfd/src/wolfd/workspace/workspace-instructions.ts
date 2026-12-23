/**
 * The workspace's hub-held instructions and standards (decision 0119) as wolfd uses them: fetched from the hub, cached on
 * disk so an outage serves the last known text (stale), and held in memory for the synchronous prompt composers.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

interface DocLike {
  name: string;
  revision: number;
  deleted: boolean;
  text?: string;
}
/** The one SDK call this needs: `client.workspaces.instructionsList({path:{id}, query:{text:"1"}})`. */
export interface InstructionsClient {
  workspaces: {
    instructionsList(
      args: { path: { id: string }; query: { text: "1" } },
      opts?: { signal?: AbortSignal },
    ): Promise<{ instructions: DocLike | null; standards: DocLike[] }>;
    /** Optional: the workspace view, read for its `instructionsSource`. */
    get?(args: { path: { id: string } }, opts?: { signal?: AbortSignal }): Promise<{ instructionsSource?: "hub" | "repo" }>;
  };
}

export interface WorkspaceInstructionsState {
  instructions?: { text: string; revision: number };
  /** Standard texts by lower-case name. */
  standards: Record<string, string>;
  /** Where the workspace says its instructions live; unset when the hub did not say (the caller falls back to its default). */
  instructionsSource?: "hub" | "repo";
  stale: boolean;
  source: "hub" | "cache" | "none";
}

export interface InstructionsChanged {
  workspace: string;
  name: string;
  revision: number;
  deleted: boolean;
}

export class WorkspaceInstructions {
  private readonly state = new Map<string, WorkspaceInstructionsState>();
  private readonly dirty = new Set<string>();
  private readonly warned = new Set<string>();

  constructor(private readonly opts: { client: InstructionsClient; cacheDir: string; log?: (line: string) => void; timeoutMs?: number }) {}

  /** The last result for `ws`, synchronously; none until the first refresh. */
  snapshot(ws: string): WorkspaceInstructionsState {
    return this.state.get(ws) ?? { standards: {}, stale: false, source: "none" };
  }

  isDirty(ws: string): boolean {
    return this.dirty.has(ws);
  }

  onChanged(ev: InstructionsChanged): void {
    this.dirty.add(ev.workspace);
  }

  async refresh(ws: string): Promise<WorkspaceInstructionsState> {
    let next: WorkspaceInstructionsState;
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), this.opts.timeoutMs ?? 5000);
      timer.unref?.();
      let m: Awaited<ReturnType<InstructionsClient["workspaces"]["instructionsList"]>>;
      let src: "hub" | "repo" | undefined;
      try {
        const [list, view] = await Promise.all([
          this.opts.client.workspaces.instructionsList({ path: { id: ws }, query: { text: "1" } }, { signal: ctl.signal }),
          Promise.resolve(this.opts.client.workspaces.get?.({ path: { id: ws } }, { signal: ctl.signal })).catch((e: unknown) => {
            if ((e as { code?: string } | null)?.code === "not_found") throw e;
            return "failed" as const;
          }),
        ]);
        m = list;
        // A transient failure of the workspace view keeps what we knew; only a real answer replaces it.
        src = view === "failed" ? (this.state.get(ws)?.instructionsSource ?? this.readCache(ws)?.instructionsSource) : view?.instructionsSource;
      } finally {
        clearTimeout(timer);
      }
      const standards: Record<string, string> = {};
      for (const s of m.standards) if (!s.deleted && s.text !== undefined) standards[s.name.toLowerCase()] = s.text;
      const i = m.instructions;
      next = {
        ...(i && !i.deleted && i.text !== undefined ? { instructions: { text: i.text, revision: i.revision } } : {}),
        standards,
        ...(src ? { instructionsSource: src } : {}),
        stale: false,
        source: "hub",
      };
      this.writeCache(ws, next);
      this.warned.delete(ws);
    } catch (err) {
      const gone = (err as { code?: string } | null)?.code === "not_found";
      if (gone) {
        try {
          rmSync(this.file(ws), { force: true });
        } catch {
          /* best effort */
        }
      }
      const cached = gone ? undefined : this.readCache(ws);
      if (gone) {
        next = { standards: {}, stale: false, source: "none" };
        // Every refresh, not once: the wolf is using an id the hub does not know, so its instructions will never load.
        this.opts.log?.(
          `error: workspace ${ws}: the hub has no workspace with this id (404); no instructions or standards load. Name the workspace in workspace.yaml \`name:\` to match.`,
        );
      } else if (cached) next = { ...cached, stale: true, source: "cache" };
      else {
        next = this.state.get(ws) ?? { standards: {}, stale: false, source: "none" };
        if (!this.warned.has(ws)) {
          this.warned.add(ws);
          this.opts.log?.(`warn: workspace ${ws}: instructions unavailable from the hub and no cache (${err instanceof Error ? err.message : String(err)})`);
        }
      }
    }
    this.dirty.delete(ws);
    this.state.set(ws, next);
    return next;
  }

  private file(ws: string): string {
    // Readable prefix plus a hash of the exact id, so two ids never share a file. Files from the old scheme are ignored.
    const hash = createHash("sha256").update(ws).digest("hex").slice(0, 8);
    return join(this.opts.cacheDir, `${ws.replace(/[^A-Za-z0-9_.-]/g, "_")}-${hash}.json`);
  }

  private writeCache(ws: string, s: WorkspaceInstructionsState): void {
    try {
      mkdirSync(this.opts.cacheDir, { recursive: true });
      const tmp = `${this.file(ws)}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ instructions: s.instructions, standards: s.standards, instructionsSource: s.instructionsSource }));
      renameSync(tmp, this.file(ws));
    } catch (err) {
      this.opts.log?.(`warn: workspace ${ws}: instructions cache not written (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  private readCache(ws: string): WorkspaceInstructionsState | undefined {
    try {
      const j = JSON.parse(readFileSync(this.file(ws), "utf8")) as {
        instructions?: { text: string; revision: number };
        standards?: Record<string, string>;
        instructionsSource?: "hub" | "repo";
      };
      return {
        ...(j.instructions ? { instructions: j.instructions } : {}),
        standards: j.standards ?? {},
        ...(j.instructionsSource ? { instructionsSource: j.instructionsSource } : {}),
        stale: true,
        source: "cache",
      };
    } catch {
      return undefined;
    }
  }
}
