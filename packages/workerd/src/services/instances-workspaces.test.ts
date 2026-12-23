import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { instancesOf } from "./instances.js";

it("reports one row per discovered workspace of a wolf, with domain, folder path and repos", async () => {
  const root = mkdtempSync(join(tmpdir(), "wd-multi-"));
  mkdirSync(join(root, "shop", "docs"), { recursive: true });
  writeFileSync(join(root, "shop", "workspace.yaml"), "version: 1\nname: shop\ndomain: store\nadapter:\n  kind: folder\n");
  mkdirSync(join(root, "blog", "mine"), { recursive: true });
  writeFileSync(join(root, "blog", "mine", "workspace.yaml"), "version: 1\nname: blog\nadapter:\n  kind: git\n");
  const rows = await instancesOf([{ identity: { name: "wolfa", domains: [] }, capability: { workspace: join(root, "blog", "mine") }, workspacesRoot: root }]);
  expect(rows).toEqual([
    { workspace: "blog", wolf: "wolfa", path: join(root, "blog"), domain: "blog", repos: [{ name: "mine", rel: "mine", kind: "folder" }] },
    { workspace: "shop", wolf: "wolfa", path: join(root, "shop"), domain: "store", repos: [{ name: "docs", rel: "docs", kind: "folder" }] },
  ]);
});

it("keeps the last row when two reports share a (wolf, workspace), as the hub does", async () => {
  const a = mkdtempSync(join(tmpdir(), "wd-dupa-"));
  const b = mkdtempSync(join(tmpdir(), "wd-dupb-"));
  for (const r of [a, b]) {
    mkdirSync(join(r, "shop", "docs"), { recursive: true });
    writeFileSync(join(r, "shop", "workspace.yaml"), "version: 1\nname: shop\nadapter:\n  kind: folder\n");
  }
  const w = (root: string) => ({ identity: { name: "wolfa", domains: [] }, capability: { workspace: root }, workspacesRoot: root });
  const rows = await instancesOf([w(a), w(b)]);
  expect(rows.map((r) => r.path)).toEqual([join(b, "shop")]);
});
