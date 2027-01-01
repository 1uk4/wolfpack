/**
 * The sub-agent records as thread rows (`<den>/wolfd/child-threads.json`), owned by the thread registry. A row is
 * `{id, conversationId, summary, child}`: the summary fields a thread shows, and the child-only policy fields. The whole
 * file is written atomically (tmp + rename), so a settle's state and outbox stay one write. threads.json is not touched.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildStore } from "./child-store.js";
import { childLinkRecorder } from "./child-links.js";
import { checkRecord } from "./child-store-file.js";
import type { ChildRecord } from "./subagent-store.js";
import { quarantine } from "../../threads/threads.js";

export const childThreadsFile = (den: string) => join(den, "wolfd", "child-threads.json");

const SUMMARY_KEYS = new Set(["state", "startedAt", "runStartedAt", "finishedAt", "tokens", "taskId", "name", "agent", "parentThreadId"]);

function toRow(rec: ChildRecord) {
  const { id, conversationId, ...rest } = rec as unknown as Record<string, unknown> & { id: string; conversationId: string };
  const summary: Record<string, unknown> = {};
  const child: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rest)) (SUMMARY_KEYS.has(k) ? summary : child)[k] = v;
  return { id, conversationId, summary, child };
}

function fromRow(raw: unknown): ChildRecord | string {
  const r = raw as { id?: unknown; conversationId?: unknown; summary?: unknown; child?: unknown } | null;
  if (!r || typeof r !== "object") return "not an object";
  if (!r.summary || typeof r.summary !== "object" || !r.child || typeof r.child !== "object") return "missing summary or child";
  return checkRecord({ ...r.child, ...r.summary, id: r.id, conversationId: r.conversationId });
}

/** The children kept in `<den>/wolfd/child-threads.json`. */
export function childThreadStore(den: string): ChildStore {
  const file = childThreadsFile(den);
  const recordLinks = childLinkRecorder(den);
  return {
    load(onError) {
      let raw: string;
      try {
        raw = readFileSync(file, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        quarantine(file, e, onError);
        return [];
      }
      try {
        const parsed = JSON.parse(raw) as { threads?: unknown[] };
        if (!parsed || !Array.isArray(parsed.threads)) throw new Error("child-threads.json has no threads array");
        const out: ChildRecord[] = [];
        for (const row of parsed.threads) {
          const r = fromRow(row);
          if (typeof r === "string") onError?.(new Error(`child-threads.json: skipped a child record (${r})`));
          else out.push(r);
        }
        recordLinks(out);
        return out;
      } catch (e) {
        quarantine(file, e, onError);
        return [];
      }
    },
    save(all) {
      mkdirSync(join(den, "wolfd"), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ threads: all.map(toRow) }));
      renameSync(tmp, file);
      recordLinks(all);
    },
  };
}
