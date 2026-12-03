/** Session size per thread type, read from a fixture <den>/session.sqlite (conversations, entries). */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { sessionSizesByType } from "./session-sizes.js";

let den: string | undefined;
afterEach(() => {
  if (den) rmSync(den, { recursive: true, force: true });
  den = undefined;
});

describe("session sizes by thread type", () => {
  it("sums entry bytes per type, counts subagents by owner, and leaves unknown (process) conversations out", () => {
    den = mkdtempSync(join(tmpdir(), "wolfd-sizes-"));
    const db = new DatabaseSync(join(den, "session.sqlite"));
    db.exec("CREATE TABLE conversations (id INTEGER PRIMARY KEY, owner_conversation_id INTEGER)");
    db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY, conversation_id INTEGER, record TEXT)");
    db.exec("INSERT INTO conversations (id, owner_conversation_id) VALUES (1, NULL), (2, NULL), (3, 1), (4, 2), (5, NULL)");
    const ins = db.prepare("INSERT INTO entries (conversation_id, record) VALUES (?, ?)");
    ins.run(1, "a".repeat(100));
    ins.run(1, "b".repeat(50));
    ins.run(2, "c".repeat(30));
    ins.run(3, "d".repeat(7));
    ins.run(4, "e".repeat(5));
    ins.run(5, "f".repeat(999)); // a process thread: no bucket
    db.close();

    const sizes = sessionSizesByType(den, { homeConversationId: "1", featureConversationIds: ["2"] });

    expect(sizes).toEqual({
      home: { threads: 1, bytes: 150 },
      feature: { threads: 1, bytes: 30 },
      subagent: { threads: 2, bytes: 12 },
    });
  });

  it("reports zeros when the den has no session store", () => {
    den = mkdtempSync(join(tmpdir(), "wolfd-sizes-"));
    expect(sessionSizesByType(den, { homeConversationId: "1", featureConversationIds: [] })).toEqual({
      home: { threads: 0, bytes: 0 },
      feature: { threads: 0, bytes: 0 },
      subagent: { threads: 0, bytes: 0 },
    });
  });
});
