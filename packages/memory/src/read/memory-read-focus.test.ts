/** F9c-5: the memory topic route reads a topic by id from whichever place it is filed in, as it did from memory/topics. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeLayoutMarker } from "@wolfpack/memory";
import { readMemoryTopic } from "./memory-read.js";

let den: string;
afterEach(() => rmSync(den, { recursive: true, force: true }));

const file = (dir: string, id: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${id}.md`),
    `---\nid: ${id}\ntitle: T ${id}\nsummary: s\nupdated: 2026-11-02 10:00\npromotable: true\nrelated: []\n---\n\nbody of ${id}\n`,
  );
};

describe("readMemoryTopic", () => {
  it("answers the same for a topic in memory/topics (legacy den) and one in a workspace, pack or inbox place (focus den)", async () => {
    den = mkdtempSync(join(tmpdir(), "memory-read-focus-"));
    file(join(den, "memory", "topics"), "old");
    const legacy = readMemoryTopic(den, "old", "den");
    expect(legacy).toMatchObject({ id: "old", scope: "den", body: "body of old", promotable: true });
    rmSync(join(den, "memory", "topics"), { recursive: true });
    file(join(den, "alpha", "topics"), "old");
    file(join(den, "pack", "topics"), "p");
    file(join(den, "inbox"), "i");
    await writeLayoutMarker(den, new Date());
    expect(readMemoryTopic(den, "old", "den")).toEqual(legacy);
    expect(readMemoryTopic(den, "p", "den")?.body).toBe("body of p");
    expect(readMemoryTopic(den, "i", "den")?.body).toBe("body of i");
  });
});
