import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildRecord } from "./subagent-store.js";

export interface ChildLink {
  id: string;
  parent: string;
  agent: string;
  name?: string;
  taskId?: string;
}

export const childLinksFile = (den: string) => join(den, "wolfd", "child-parents.json");

export function childLinkRecorder(den: string): (records: readonly ChildRecord[]) => void {
  const file = childLinksFile(den);
  let warned = false;
  return (records) => {
    try {
      let links: Record<string, ChildLink> = {};
      try {
        links = JSON.parse(readFileSync(file, "utf8")) as Record<string, ChildLink>;
      } catch (e) {
        if (e instanceof SyntaxError) renameSync(file, `${file}.corrupt-${Date.now()}`);
        else if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      let changed = false;
      for (const r of records) {
        const key = `conv-${r.conversationId}`;
        const link: ChildLink = {
          id: r.id,
          parent: r.parentThreadId,
          agent: r.agent,
          ...(r.name ? { name: r.name } : {}),
          ...(r.taskId ? { taskId: r.taskId } : {}),
        };
        if (JSON.stringify(links[key]) === JSON.stringify(link)) continue;
        links[key] = link;
        changed = true;
      }
      if (!changed) return;
      mkdirSync(join(den, "wolfd"), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(links));
      renameSync(tmp, file);
    } catch (e) {
      if (!warned) console.warn(`helper links not written to ${file}: ${(e as Error).message}`);
      warned = true;
    }
  };
}
