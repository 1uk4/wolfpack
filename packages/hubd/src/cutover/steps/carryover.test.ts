import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "vitest";
import { createGraphPositionsStore } from "../../graph-positions.js";
import { carryover } from "./carryover.js";

function fx() {
  const root = mkdtempSync(join(tmpdir(), "carry-"));
  const hubData = join(root, "hub");
  const backupDir = join(root, "backup");
  const old = join(root, "old-console");
  mkdirSync(join(hubData, "prefs", "owner"), { recursive: true });
  mkdirSync(join(hubData, "auth"), { recursive: true });
  mkdirSync(backupDir, { recursive: true });
  mkdirSync(join(old, "graph"), { recursive: true });
  return { hubData, backupDir, old, ctx: { hubData, backupDir, log: () => {}, oldConsoleData: old } };
}
const tokens = JSON.stringify({ tokens: [{ id: "t1", hash: "aa", label: "alpha-phone", kind: "browser", owner: "owner", createdAt: "x" }], pairings: [] });

describe("carryover step", () => {
  it("copies render settings byte-equal, keeps the original, never overwrites a target", async () => {
    const f = fx();
    writeFileSync(join(f.hubData, "auth", "tokens.json"), tokens);
    const src = join(f.hubData, "prefs", "owner", "graph.render-settings.json");
    writeFileSync(src, '{"a": 1}\n');
    await carryover.run(f.ctx);
    const dst = join(f.hubData, "prefs", "owner", "console.render-settings.json");
    assert.equal(readFileSync(dst, "utf8"), '{"a": 1}\n');
    assert.equal(readFileSync(src, "utf8"), '{"a": 1}\n');
    writeFileSync(src, '{"a": 2}');
    writeFileSync(dst, '{"keep":true}');
    await carryover.run(f.ctx);
    assert.equal(readFileSync(dst, "utf8"), '{"keep":true}');
  });

  it("writes old positions before first start and a first hub start does not clobber them", async () => {
    const f = fx();
    writeFileSync(join(f.old, "graph", "positions.json"), JSON.stringify({ n1: { x: 1, y: 2 } }));
    await carryover.run(f.ctx);
    const store = createGraphPositionsStore(f.hubData);
    assert.deepEqual(await store.get(), { n1: { x: 1, y: 2 } });
    await store.merge({ n2: { x: 3, y: 4 } });
    assert.deepEqual(Object.keys(await createGraphPositionsStore(f.hubData).get()).sort(), ["n1", "n2"]);
    // an existing target is left alone
    writeFileSync(join(f.old, "graph", "positions.json"), JSON.stringify({ z: { x: 9, y: 9 } }));
    await carryover.run(f.ctx);
    assert.equal(Object.keys(await createGraphPositionsStore(f.hubData).get()).includes("z"), false);
  });

  it("keeps an existing signing key in place; without one, the checklist lists devices to re-pair", async () => {
    const f = fx();
    writeFileSync(join(f.hubData, "auth", "tokens.json"), tokens);
    await carryover.run(f.ctx);
    const md = readFileSync(join(f.backupDir, "checklist.d", "carryover.md"), "utf8");
    assert.match(md, /re-pair/);
    assert.match(md, /alpha-phone/);
    const g = fx();
    const key = JSON.stringify({ kid: "k", privateKeyPem: "p", publicKeyPem: "q" });
    writeFileSync(join(g.hubData, "auth", "signing-key.json"), key);
    writeFileSync(join(g.hubData, "auth", "tokens.json"), tokens);
    writeFileSync(join(g.old, "graph", "positions.json"), "{}");
    await carryover.run(g.ctx);
    assert.equal(readFileSync(join(g.hubData, "auth", "signing-key.json"), "utf8"), key);
    assert.equal(existsSync(join(g.backupDir, "checklist.d", "carryover.md")), false);
  });

  it("second apply is a no-op: check reports done after run", async () => {
    const f = fx();
    writeFileSync(join(f.hubData, "auth", "tokens.json"), tokens);
    writeFileSync(join(f.hubData, "prefs", "owner", "graph.render-settings.json"), "{}");
    writeFileSync(join(f.old, "graph", "positions.json"), "{}");
    assert.equal((await carryover.check(f.ctx)).state, "pending");
    await carryover.run(f.ctx);
    assert.equal((await carryover.check(f.ctx)).state, "done");
  });
});
