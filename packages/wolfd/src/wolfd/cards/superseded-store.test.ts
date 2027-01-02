import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cardResult } from "@wolfpack/engine/turn/cards.js";
import type { ThreadHost } from "../threads/thread.js";
import { CardTracker } from "./cards.js";
import { ThreadCardOps, type CardsPort } from "./thread-cards.js";

const row = cardResult({ tool: "ask", fields: [{ id: "answer", kind: "free-text", label: "?" }] }).details;

function thread(den: string) {
  const tracker = new CardTracker("w/f");
  const host = { den, emitWolf() {}, onError() {} } as unknown as ThreadHost;
  const ops = new ThreadCardOps({
    id: "w/f",
    host,
    tracker,
    answer: {} as CardsPort["answer"],
    emit() {},
    relayToAncestors() {},
    notify() {},
    syncStatus() {},
    refreshAncestorStatus() {},
  } as unknown as CardsPort);
  const raise = (callId: string) => tracker.apply({ kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: callId, details: row }] } as never);
  return { ops, raise };
}

describe("stored card closes", () => {
  it("keeps every closed id across a restart, and the progress of the newest 50 only", () => {
    const den = mkdtempSync(join(tmpdir(), "superseded-"));
    try {
      const file = join(den, "superseded", "w%2Ff.json");
      mkdirSync(join(den, "superseded"));
      writeFileSync(file, JSON.stringify(Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`paged${i}`, { pagesDone: 1 }]))));
      const first = thread(den);
      first.raise("skipped");
      first.ops.dismissCard("skipped");
      const later = Array.from({ length: 51 }, (_, i) => `later${i}`);
      later.forEach(first.raise);
      first.ops.supersedePending();
      const stored = thread(den).ops.superseded();
      expect([...stored.keys()]).toEqual([...Array.from({ length: 50 }, (_, i) => `paged${i}`), "skipped", ...later]);
      expect([...stored.values()].filter((p) => p.pagesDone > 0)).toHaveLength(50);
    } finally {
      rmSync(den, { recursive: true, force: true });
    }
  });
});
