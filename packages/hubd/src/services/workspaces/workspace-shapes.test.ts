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

describe("workspace shape exact bytes", () => {
  it("writes the default shape as exactly these bytes", async () => {
    await createWorkspaceShape(dir, "alpha");
    expect(await readFile(join(dir, "workspaces", "alpha", "shape.json"), "utf8")).toBe("{\n  \"version\": 1,\n  \"revision\": 1,\n  \"kinds\": [\n    {\n      \"name\": \"initiative\",\n      \"role\": \"container\",\n      \"parents\": [],\n      \"needsCriteria\": false\n    },\n    {\n      \"name\": \"feature\",\n      \"role\": \"deliverable\",\n      \"parents\": [\n        \"initiative\"\n      ],\n      \"needsCriteria\": false\n    },\n    {\n      \"name\": \"task\",\n      \"role\": \"unit\",\n      \"parents\": [\n        \"feature\",\n        \"initiative\"\n      ],\n      \"needsCriteria\": true\n    },\n    {\n      \"name\": \"issue\",\n      \"role\": \"unit\",\n      \"parents\": [\n        \"feature\",\n        \"initiative\"\n      ],\n      \"needsCriteria\": false\n    },\n    {\n      \"name\": \"spike\",\n      \"role\": \"unit\",\n      \"parents\": [\n        \"feature\",\n        \"initiative\"\n      ],\n      \"needsCriteria\": false\n    },\n    {\n      \"name\": \"idea\",\n      \"role\": \"note\",\n      \"parents\": [],\n      \"needsCriteria\": false,\n      \"stages\": [\n        \"idea\",\n        \"cancelled\"\n      ]\n    }\n  ],\n  \"stages\": [\n    {\n      \"name\": \"idea\",\n      \"phase\": \"open\"\n    },\n    {\n      \"name\": \"plan\",\n      \"phase\": \"open\"\n    },\n    {\n      \"name\": \"feasibility\",\n      \"phase\": \"ready\"\n    },\n    {\n      \"name\": \"approved\",\n      \"phase\": \"ready\"\n    },\n    {\n      \"name\": \"in_build\",\n      \"phase\": \"active\"\n    },\n    {\n      \"name\": \"blocked\",\n      \"phase\": \"waiting\"\n    },\n    {\n      \"name\": \"shipped\",\n      \"phase\": \"done\"\n    },\n    {\n      \"name\": \"live\",\n      \"phase\": \"done\"\n    },\n    {\n      \"name\": \"cancelled\",\n      \"phase\": \"closed\"\n    }\n  ],\n  \"placement\": {\n    \"maxDeliverableDepth\": 2\n  },\n  \"gates\": {\n    \"graduate\": \"owner\",\n    \"archive\": \"owner\",\n    \"reassign\": \"owner\"\n  },\n  \"adapter\": {\n    \"kind\": \"git\",\n    \"capabilities\": {\n      \"isolate\": true,\n      \"status\": true,\n      \"history\": true,\n      \"review\": false\n    }\n  },\n  \"roles\": {}\n}\n");
  });
});
