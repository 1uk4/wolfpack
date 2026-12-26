/**
 * Session size per thread type, for the settings report (docs/architecture/thread.md §2). Read-only: opens
 * `<den>/session.sqlite` and sums `LENGTH(record)` of the `entries` rows per conversation. Nothing is deleted
 * (pi-durable has no delete). Conversations that are no home, feature or subagent thread (process threads) have no bucket.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SessionSizes } from "@wolfpack/protocol";

const empty = (): SessionSizes => ({ home: { threads: 0, bytes: 0 }, feature: { threads: 0, bytes: 0 }, subagent: { threads: 0, bytes: 0 } });

export function sessionSizesByType(den: string | undefined, ids: { homeConversationId: string; featureConversationIds: readonly string[] }): SessionSizes {
  const out = empty();
  const file = join(den ?? "", "session.sqlite");
  if (!den || !existsSync(file)) return out;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 1000");
    const owned = new Set(
      (db.prepare("SELECT id FROM conversations WHERE owner_conversation_id IS NOT NULL").all() as { id: number }[]).map((r) => String(r.id)),
    );
    const rows = db.prepare("SELECT conversation_id AS id, SUM(LENGTH(record)) AS bytes FROM entries GROUP BY conversation_id").all() as {
      id: number;
      bytes: number;
    }[];
    const features = new Set(ids.featureConversationIds);
    for (const r of rows) {
      const id = String(r.id);
      const bucket = owned.has(id) ? out.subagent : id === ids.homeConversationId ? out.home : features.has(id) ? out.feature : undefined;
      if (bucket) bucket.bytes += r.bytes;
    }
    // Threads count conversations that exist, even before they hold an entry.
    const all = (db.prepare("SELECT id FROM conversations").all() as { id: number }[]).map((r) => String(r.id));
    for (const id of all) {
      if (owned.has(id)) out.subagent.threads += 1;
      else if (id === ids.homeConversationId) out.home.threads += 1;
      else if (features.has(id)) out.feature.threads += 1;
    }
  } finally {
    db.close();
  }
  return out;
}
