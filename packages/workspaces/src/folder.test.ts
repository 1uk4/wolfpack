import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureFolderWorkspace } from "./folder.js";

describe("ensureFolderWorkspace", () => {
  it("creates the folder with a marker, then leaves existing files alone", () => {
    const root = mkdtempSync(join(tmpdir(), "folder-ws-"));
    const first = ensureFolderWorkspace(root, "personal");
    expect(first).toEqual({ path: join(root, "workspaces", "personal"), created: true });
    expect(JSON.parse(readFileSync(join(first.path, ".wolfpack", "workspace.json"), "utf8"))).toEqual({ id: "personal" });
    writeFileSync(join(first.path, "notes.md"), "mine");
    const second = ensureFolderWorkspace(root, "personal");
    expect(second.created).toBe(false);
    expect(readFileSync(join(first.path, "notes.md"), "utf8")).toBe("mine");
  });

  it("rejects ids that could escape the workspaces folder", () => {
    const root = mkdtempSync(join(tmpdir(), "folder-ws-"));
    expect(() => ensureFolderWorkspace(root, "../evil")).toThrow(/invalid workspace id/);
    expect(() => ensureFolderWorkspace(root, "a/b")).toThrow(/invalid workspace id/);
  });
});
