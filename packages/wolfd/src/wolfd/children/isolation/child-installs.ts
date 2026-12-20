/** Dependency installs in flight for children that have not been given their brief yet, by child id. */
import type { InstallResult } from "@wolfpack/workspaces";
import { workspace } from "../../adapters/workspace.js";
const { installDependencies } = workspace();

export interface Install {
  ctl: AbortController;
  path: string;
  p: Promise<InstallResult>;
}

export class Installs {
  private readonly byChild = new Map<string, Install>();

  /** Start the child's install (never throws); `onResult` sees every outcome. */
  start(id: string, path: string, onResult: (r: InstallResult) => void): void {
    const ctl = new AbortController();
    const p = installDependencies(path, { signal: ctl.signal }).then((r) => {
      onResult(r);
      return r;
    });
    this.byChild.set(id, { ctl, path, p });
  }

  get(id: string): Install | undefined {
    return this.byChild.get(id);
  }

  has(id: string): boolean {
    return this.byChild.has(id);
  }

  delete(id: string): void {
    this.byChild.delete(id);
  }

  /** Cancel a child's install (kills pnpm) and forget it, so nothing is submitted for it afterwards. */
  abort(id: string): void {
    const e = this.byChild.get(id);
    if (!e) return;
    this.byChild.delete(id);
    e.ctl.abort();
  }

  abortAt(path: string): void {
    for (const [id, e] of [...this.byChild]) if (e.path === path) this.abort(id);
  }

  abortAll(): void {
    for (const id of [...this.byChild.keys()]) this.abort(id);
  }
}
