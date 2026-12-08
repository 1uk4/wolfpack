/**
 * The workspace's hub-held instructions and standards (decision 0119) as wolfd uses them: fetched from the hub, cached on
 * disk so an outage serves the last known text (stale), and held in memory for the synchronous prompt composers.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface DocLike {
  name: string;
  revision: number;
  deleted: boolean;
  text?: string;
}
/** The one SDK call this needs: `client.workspaces.instructionsList({path:{id}, query:{text:"1"}})`. */
export interface InstructionsClient {
  workspaces: { instructionsList(args: { path: { id: string }; query: { text: "1" } }): Promise<{ instructions: DocLike | null; standards: DocLike[] }> };
}

export interface WorkspaceInstructionsState {
  instructions?: { text: string; revision: number };
  /** Standard texts by lower-case name. */
  standards: Record<string, string>;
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

  constructor(private readonly opts: { client: InstructionsClient; cacheDir: string; log?: (line: string) => void }) {}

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
      const m = await this.opts.client.workspaces.instructionsList({ path: { id: ws }, query: { text: "1" } });
      const standards: Record<string, string> = {};
      for (const s of m.standards) if (!s.deleted && s.text !== undefined) standards[s.name.toLowerCase()] = s.text;
      const i = m.instructions;
      next = { ...(i && !i.deleted && i.text !== undefined ? { instructions: { text: i.text, revision: i.revision } } : {}), standards, stale: false, source: "hub" };
      this.writeCache(ws, next);
      this.warned.delete(ws);
    } catch (err) {
      const cached = this.readCache(ws);
      if (cached) next = { ...cached, stale: true, source: "cache" };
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
    return join(this.opts.cacheDir, `${ws.replace(/[^A-Za-z0-9_.-]/g, "_")}.json`);
  }

  private writeCache(ws: string, s: WorkspaceInstructionsState): void {
    try {
      mkdirSync(this.opts.cacheDir, { recursive: true });
      const tmp = `${this.file(ws)}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ instructions: s.instructions, standards: s.standards }));
      renameSync(tmp, this.file(ws));
    } catch (err) {
      this.opts.log?.(`warn: workspace ${ws}: instructions cache not written (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  private readCache(ws: string): WorkspaceInstructionsState | undefined {
    try {
      const j = JSON.parse(readFileSync(this.file(ws), "utf8")) as { instructions?: { text: string; revision: number }; standards?: Record<string, string> };
      return { ...(j.instructions ? { instructions: j.instructions } : {}), standards: j.standards ?? {}, stale: true, source: "cache" };
    } catch {
      return undefined;
    }
  }
}
