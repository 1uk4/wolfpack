import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_WORKSPACE_SHAPE } from "@wolfpack/protocol";
import {
  createWorkspaceShape,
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
