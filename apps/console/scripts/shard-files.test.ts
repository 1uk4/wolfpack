// wolfpack-test: no-cache
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseShard, shardFiles } from "./shard-files.mjs";

const FILES = ["tests/e.test.ts", "tests/a.test.ts", "tests/c.test.ts", "tests/b.test.ts", "tests/d.test.ts", "tests/f.test.ts", "tests/g.test.ts"];

describe("shardFiles", () => {
  it("gives every file to exactly one shard", () => {
    const shards = [1, 2, 3].map((n) => shardFiles(FILES, n, 3));
    assert.deepEqual(shards.flat().sort(), [...FILES].sort());
  });

  it("spreads the slow files, even ones that sit a shard's stride apart in the sorted list", () => {
    const slow = [
      "src/shared/chat-bar/chat-bar.test.tsx",
      "src/systems/pack/views/connections/connections.test.tsx",
      "src/systems/pack/views/connections/helper.test.tsx",
    ];
    const files = [
      slow[0],
      "src/shared/d.test.ts",
      "src/shared/e.test.ts",
      slow[1],
      "src/systems/pack/views/connections/d.test.ts",
      "src/systems/pack/views/connections/e.test.ts",
      slow[2],
    ];
    const perShard = [1, 2, 3].map((n) => shardFiles(files, n, 3).filter((f) => slow.includes(f)).length);
    assert.deepEqual(perShard, [1, 1, 1]);
  });

  it("puts every test file in the tree, .tsx included, in exactly one of the 5 CI shards", () => {
    const root = fileURLToPath(new URL("..", import.meta.url));
    const files = ["src", "scripts"].flatMap((top) =>
      readdirSync(join(root, top), { recursive: true, encoding: "utf8" })
        .filter((f) => /\.test\.tsx?$/.test(f))
        .map((f) => `${top}/${f}`),
    );
    assert.ok(files.some((f) => f.endsWith(".test.tsx")));
    const shards = [1, 2, 3, 4, 5].map((n) => shardFiles(files, n, 5));
    assert.deepEqual(shards.flat().sort(), files.sort());
  });

  it("does not depend on the input order", () => {
    assert.deepEqual(shardFiles([...FILES].reverse(), 2, 3), shardFiles(FILES, 2, 3));
  });
});

describe("parseShard", () => {
  it("reads N/M and rejects anything else", () => {
    assert.deepEqual(parseShard("2/3"), { index: 2, total: 3 });
    assert.throws(() => parseShard("4/3"), /bad shard spec "4\/3".*need 1 <= N <= M/);
    assert.throws(() => parseShard("0/3"), /bad shard spec "0\/3".*need 1 <= N <= M/);
    assert.throws(() => parseShard("two"), /bad shard spec "two".*want N\/M/);
  });
});
