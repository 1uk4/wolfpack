import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_SHAPE } from "@wolfpack/protocol";
import {
  createWorkspaceShape,
  deleteWorkspaceShape,
  shapeOfSync,
  listWorkspaceShapes,
  pushWorkspaceShape,
  readWorkspaceShape,
  storedAdapterKindSync,
  updateHubOwnedShape,
} from "./workspace-shapes.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "hubd-shapes-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const { revision: _r, roles: _o, ...file } = DEFAULT_WORKSPACE_SHAPE;

describe("storedAdapterKindSync", () => {
  it("names the adapter only of a stored shape; no file means undefined, never a default", async () => {
    expect(storedAdapterKindSync(dir, "alpha")).toBeUndefined();
    const made = await createWorkspaceShape(dir, "alpha");
    expect(storedAdapterKindSync(dir, "alpha")).toBe(made.adapter.kind);
  });
});

describe("workspace shape store", () => {
  it("creates at revision 1, reads it back and lists the name", async () => {
    const made = await createWorkspaceShape(dir, "alpha");
    expect(made.revision).toBe(1);
    expect(await readWorkspaceShape(dir, "alpha")).toEqual(made);
    expect(await readWorkspaceShape(dir, "demo")).toBeUndefined();
    expect(await listWorkspaceShapes(dir)).toEqual(["alpha"]);
    await expect(createWorkspaceShape(dir, "alpha")).rejects.toMatchObject({ code: "conflict" });
  });

  it("keeps hub gates and roles on a push, takes the rest, and refuses a stale push", async () => {
    await createWorkspaceShape(dir, "alpha");
    await updateHubOwnedShape(dir, "alpha", { gates: { graduate: "owner", archive: "none", reassign: "owner" }, roles: { ranger: "reader" } });
    const pushed = { ...file, gates: { graduate: "none", archive: "owner", reassign: "none" } as const, placement: { maxDeliverableDepth: 3 } };
    const { shape, previous } = await pushWorkspaceShape(dir, "alpha", pushed, 2);
    expect(previous).toBe(2);
    expect(shape.revision).toBe(3);
    expect(shape.placement.maxDeliverableDepth).toBe(3);
    expect(shape.gates.archive).toBe("none");
    expect(shape.roles).toEqual({ ranger: "reader" });
    await expect(pushWorkspaceShape(dir, "alpha", pushed, 2)).rejects.toMatchObject({ code: "conflict" });
    expect((await readWorkspaceShape(dir, "alpha"))?.revision).toBe(3);
  });

  it("refuses an invalid pushed shape and leaves the stored one", async () => {
    await createWorkspaceShape(dir, "alpha");
    const bad = { ...file, stages: file.stages.filter((s) => s.phase !== "closed") };
    await expect(pushWorkspaceShape(dir, "alpha", bad, 1)).rejects.toMatchObject({ code: "invalid_request" });
    expect((await readWorkspaceShape(dir, "alpha"))?.revision).toBe(1);
  });

  it("refuses a name that could escape the store", async () => {
    await expect(readWorkspaceShape(dir, "../x")).rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("workspace shape files on disk", () => {
  it("writes 2-space JSON with one trailing newline, and no temp file is left", async () => {
    await createWorkspaceShape(dir, "alpha");
    const raw = await readFile(join(dir, "workspaces", "alpha", "shape.json"), "utf8");
    expect(raw.startsWith('{\n  "')).toBe(true);
    expect(raw.endsWith("}\n")).toBe(true);
    expect(raw).toBe(`${JSON.stringify(JSON.parse(raw), null, 2)}\n`);
    expect(await readdir(join(dir, "workspaces", "alpha"))).toEqual(["shape.json"]);
  });

  it("loads a hand-written shape file, and gives defaults / an error for a corrupt one", async () => {
    const made = await createWorkspaceShape(dir, "alpha");
    await mkdir(join(dir, "workspaces", "beta"), { recursive: true });
    await writeFile(join(dir, "workspaces", "beta", "shape.json"), JSON.stringify(made));
    expect((await readWorkspaceShape(dir, "beta"))?.revision).toBe(1);
    await writeFile(join(dir, "workspaces", "beta", "shape.json"), "{not json");
    await expect(readWorkspaceShape(dir, "beta")).rejects.toThrow();
    expect(shapeOfSync(dir, "beta")).toEqual(DEFAULT_WORKSPACE_SHAPE);
    expect(storedAdapterKindSync(dir, "beta")).toBeUndefined();
    expect(await listWorkspaceShapes(dir)).toEqual(["alpha"]);
  });

  it("deletes a workspace folder and tolerates a missing store", async () => {
    expect(await listWorkspaceShapes(dir)).toEqual([]);
    await createWorkspaceShape(dir, "alpha");
    await deleteWorkspaceShape(dir, "alpha");
    await deleteWorkspaceShape(dir, "alpha");
    expect(await readWorkspaceShape(dir, "alpha")).toBeUndefined();
  });
});
