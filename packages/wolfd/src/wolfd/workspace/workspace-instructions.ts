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
  rules?: string;
  /** Standard texts by lower-case name. */
  standards: Record<string, string>;
  /** Where the workspace says its instructions live; unset when the hub did not say (the caller falls back to its default). */
  instructionsSource?: "hub" | "repo";
  stale: boolean;
  source: "hub" | "cache" | "none";
  gone?: boolean;
  denied?: boolean;
}

export interface InstructionsChanged {
  workspace: string;
  name: string;
  revision: number;
  deleted: boolean;
}

const OVERTAKEN = "overtaken";

export class WorkspaceInstructions {
  private readonly state = new Map<string, WorkspaceInstructionsState>();
  /** Changes heard of per workspace, and how many of them the last refresh had: behind means dirty. */
  private readonly changes = new Map<string, number>();
  private readonly applied = new Map<string, number>();
  /** A refresh that has not started: whoever asks meanwhile gets this one. */
  private readonly queued = new Map<string, Promise<WorkspaceInstructionsState>>();
  private running: Promise<unknown> = Promise.resolve();
  /** The fetch that is out, and how many changes it was asked with. */
  private readonly out = new Map<string, { seen: number; result: Promise<WorkspaceInstructionsState> }>();
  private readonly warned = new Set<string>();
  private readonly aborts = new Map<string, AbortController>();
  private closed = false;

  constructor(private readonly opts: { client: InstructionsClient; cacheDir: string; log?: (line: string) => void; timeoutMs?: number }) {}

  /** The last result for `ws`, synchronously; none until the first refresh. */
  snapshot(ws: string): WorkspaceInstructionsState {
    return this.state.get(ws) ?? { standards: {}, stale: false, source: "none" };
  }

  isDirty(ws: string): boolean {
    return (this.changes.get(ws) ?? 0) > (this.applied.get(ws) ?? 0);
  }

  onChanged(ev: InstructionsChanged): void {
    this.changes.set(ev.workspace, (this.changes.get(ev.workspace) ?? 0) + 1);
    // The fetch that is out may hang and would hold the new one back: give it up and ask again.
    this.aborts.get(ev.workspace)?.abort(OVERTAKEN);
  }

  /** Nothing is written from here on: the den may be gone. */
  close(): void {
    this.closed = true;
    for (const c of this.aborts.values()) c.abort();
  }

  /** Refreshes run one after another, so an older answer never lands on top of a newer one. */
  refresh(ws: string): Promise<WorkspaceInstructionsState> {
    const waiting = this.queued.get(ws);
    if (waiting) return waiting;
    const out = this.out.get(ws);
    if (out && out.seen >= (this.changes.get(ws) ?? 0)) return out.result;
    const next: Promise<WorkspaceInstructionsState> = this.running.then(() => {
      this.queued.delete(ws);
      const result = this.fetch(ws).finally(() => this.out.delete(ws));
      this.out.set(ws, { seen: this.changes.get(ws) ?? 0, result });
      return result;
    });
    this.queued.set(ws, next);
    this.running = next.catch(() => {});
    return next;
  }

  private async fetch(ws: string): Promise<WorkspaceInstructionsState> {
    const seen = this.changes.get(ws) ?? 0;
    let next: WorkspaceInstructionsState;
    /** Whether the hub answered: a failed fetch leaves the change unapplied, for the next turn to ask again. */
    let answered = true;
    let denied = false;
    const ctl = new AbortController();
    this.aborts.set(ws, ctl);
    try {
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
      if (this.closed) return this.snapshot(ws);
      const docs: Record<string, string> = {};
      for (const s of m.standards) if (!s.deleted && s.text !== undefined) docs[s.name.toLowerCase()] = s.text;
      const { rules, ...standards } = docs;
      const i = m.instructions;
      next = {
        ...(i && !i.deleted && i.text !== undefined ? { instructions: { text: i.text, revision: i.revision } } : {}),
        ...(rules?.trim() ? { rules } : {}),
        standards,
        ...(src ? { instructionsSource: src } : {}),
        stale: false,
        source: "hub",
      };
      this.writeCache(ws, next);
      this.warned.delete(ws);
    } catch (err) {
      if (this.closed) return this.snapshot(ws);
      if (ctl.signal.reason === OVERTAKEN) {
        const out = this.out.get(ws);
        if (out) out.seen = this.changes.get(ws) ?? 0;
        return this.fetch(ws);
      }
      const code = (err as { code?: string } | null)?.code;
      const gone = code === "not_found";
      denied = code === "forbidden";
      answered = gone || denied;
      // Rules cached before access was refused must not come back on a later hub drop.
      if (gone || denied) {
        try {
          rmSync(this.file(ws), { force: true });
        } catch {
          /* best effort */
        }
      }
      const cached = gone || denied ? undefined : this.readCache(ws);
      if (gone) {
        next = { standards: {}, stale: false, source: "none", gone: true };
        if (!this.warned.has(ws))
          this.opts.log?.(
            `error: workspace ${ws}: the hub has no workspace with this id (404); no instructions or standards load. Name the workspace in workspace.yaml \`name:\` to match.`,
          );
        this.warned.add(ws);
      } else if (cached) next = { ...cached, stale: true, source: "cache" };
      else {
        next = this.state.get(ws) ?? { standards: {}, stale: false, source: "none" };
        if (!this.warned.has(ws)) {
          this.warned.add(ws);
          this.opts.log?.(`warn: workspace ${ws}: instructions unavailable from the hub and no cache (${err instanceof Error ? err.message : String(err)})`);
        }
      }
    }
    if (answered) this.applied.set(ws, seen);
    if (denied) next = { ...next, rules: undefined, denied };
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
      writeFileSync(tmp, JSON.stringify({ instructions: s.instructions, rules: s.rules, standards: s.standards, instructionsSource: s.instructionsSource }));
      renameSync(tmp, this.file(ws));
    } catch (err) {
      this.opts.log?.(`warn: workspace ${ws}: instructions cache not written (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  private readCache(ws: string): WorkspaceInstructionsState | undefined {
    try {
      const j = JSON.parse(readFileSync(this.file(ws), "utf8")) as {
        instructions?: { text: string; revision: number };
        rules?: string;
        standards?: Record<string, string>;
        instructionsSource?: "hub" | "repo";
      };
      const { rules: asStandard, ...standards } = j.standards ?? {};
      const rules = j.rules ?? asStandard;
      return {
        ...(j.instructions ? { instructions: j.instructions } : {}),
        ...(rules?.trim() ? { rules } : {}),
        standards,
        ...(j.instructionsSource ? { instructionsSource: j.instructionsSource } : {}),
        stale: true,
        source: "cache",
      };
    } catch {
      return undefined;
    }
  }
}
