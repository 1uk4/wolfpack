import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorkspaceInstructions, type InstructionsClient } from "./workspace-instructions.js";

const doc = (name: string, revision: number, text: string, deleted = false) => ({
  name,
  revision,
  updatedAt: "t",
  updatedBy: "o",
  deleted,
  bytes: text.length,
  text,
});

function stub(manifest: () => unknown) {
  const client: InstructionsClient = { workspaces: { instructionsList: async () => manifest() as never } };
  return client;
}

describe("WorkspaceInstructions", () => {
  const setup = (client: InstructionsClient, cacheDir = mkdtempSync(join(tmpdir(), "wi-"))) => {
    const logs: string[] = [];
    return { cacheDir, logs, wi: new WorkspaceInstructions({ client, cacheDir, log: (l) => logs.push(l) }) };
  };

  it("fetches the hub docs, skipping deleted ones, and snapshots them", async () => {
    const { wi } = setup(stub(() => ({ instructions: doc("instructions", 3, "Be kind"), standards: [doc("testing", 1, "T"), doc("git", 2, "G", true)] })));
    const r = await wi.refresh("ranger");
    expect(r).toEqual({ instructions: { text: "Be kind", revision: 3 }, standards: { testing: "T" }, stale: false, source: "hub" });
    expect(wi.snapshot("ranger")).toEqual(r);
  });

  it("serves the disk cache as stale when the hub is unreachable, and survives a restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wi-"));
    await setup(
      stub(() => ({ instructions: doc("instructions", 1, "I"), standards: [] })),
      dir,
    ).wi.refresh("ranger");
    expect(readdirSync(dir)).toEqual([expect.stringMatching(/^ranger-[0-9a-f]{8}\.json$/)]);
    const down = setup(
      stub(() => {
        throw new Error("down");
      }),
      dir,
    );
    expect(await down.wi.refresh("ranger")).toEqual({ instructions: { text: "I", revision: 1 }, standards: {}, stale: true, source: "cache" });
  });

  it("keeps ids that differ only in unsafe characters in separate cache files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wi-"));
    await setup(
      stub(() => ({ instructions: doc("instructions", 1, "A"), standards: [] })),
      dir,
    ).wi.refresh("a/b");
    await setup(
      stub(() => ({ instructions: doc("instructions", 1, "B"), standards: [] })),
      dir,
    ).wi.refresh("a_b");
    const down = stub(() => {
      throw new Error("down");
    });
    expect((await setup(down, dir).wi.refresh("a/b")).instructions?.text).toBe("A");
    expect((await setup(down, dir).wi.refresh("a_b")).instructions?.text).toBe("B");
  });

  it("drops the disk cache and serves nothing when the hub says the workspace is gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wi-"));
    await setup(
      stub(() => ({ instructions: doc("instructions", 1, "I"), standards: [] })),
      dir,
    ).wi.refresh("ranger");
    const gone = setup(
      stub(() => {
        throw Object.assign(new Error("nope"), { code: "not_found" });
      }),
      dir,
    );
    expect((await gone.wi.refresh("ranger")).source).toBe("none");
    expect(readdirSync(dir)).toEqual([]);
    expect(
      (
        await setup(
          stub(() => {
            throw new Error("down");
          }),
          dir,
        ).wi.refresh("ranger")
      ).source,
    ).toBe("none");
  });

  it("keeps the previous instructionsSource when only the workspace view fails", async () => {
    let fail = false;
    const client: InstructionsClient = {
      workspaces: {
        instructionsList: async () => ({ instructions: doc("instructions", 1, "I"), standards: [] }) as never,
        get: async () => {
          if (fail) throw new Error("blip");
          return { instructionsSource: "hub" as const };
        },
      },
    };
    const dir = mkdtempSync(join(tmpdir(), "wi-"));
    const { wi } = setup(client, dir);
    await wi.refresh("ranger");
    fail = true;
    expect((await wi.refresh("ranger")).instructionsSource).toBe("hub");
    expect((await setup(client, dir).wi.refresh("ranger")).instructionsSource).toBe("hub");
  });

  it("returns none with one warning per workspace when there is no hub and no cache", async () => {
    const { wi, logs } = setup(
      stub(() => {
        throw new Error("down");
      }),
    );
    expect((await wi.refresh("ranger")).source).toBe("none");
    await wi.refresh("ranger");
    expect(logs.filter((l) => l.includes("ranger"))).toHaveLength(1);
  });

  it("marks a workspace dirty on a changed event so the next refresh refetches", async () => {
    let rev = 1;
    const { wi } = setup(stub(() => ({ instructions: doc("instructions", rev, "v" + rev), standards: [] })));
    await wi.refresh("ranger");
    expect(wi.isDirty("ranger")).toBe(false);
    rev = 2;
    wi.onChanged({ workspace: "ranger", name: "instructions", revision: 2, deleted: false });
    expect(wi.isDirty("ranger")).toBe(true);
    expect((await wi.refresh("ranger")).instructions?.revision).toBe(2);
    expect(wi.isDirty("ranger")).toBe(false);
  });

  it("a change event marks the workspace dirty; the next refresh serves the new revision and the hub's instructionsSource", async () => {
    let rev = 1;
    const client: InstructionsClient = {
      workspaces: {
        instructionsList: async () => ({ instructions: doc("instructions", rev, `v${rev}`), standards: [doc("testing", rev, `T${rev}`)] }) as never,
        get: async () => ({ instructionsSource: "hub" as const }),
      },
    };
    const { wi } = setup(client);
    expect((await wi.refresh("ranger")).instructionsSource).toBe("hub");
    expect(wi.isDirty("ranger")).toBe(false);
    rev = 2;
    wi.onChanged({ workspace: "ranger", name: "instructions", revision: 2, deleted: false });
    expect(wi.isDirty("ranger")).toBe(true);
    await wi.refresh("ranger");
    expect(wi.snapshot("ranger").instructions).toEqual({ text: "v2", revision: 2 });
    expect(wi.snapshot("ranger").standards).toEqual({ testing: "T2" });
    expect(wi.isDirty("ranger")).toBe(false);
  });

  it("logs a clear error on every refresh when the hub has no workspace with that id", async () => {
    const { wi, logs } = setup(
      stub(() => {
        throw Object.assign(new Error("nope"), { code: "not_found" });
      }),
    );
    await wi.refresh("ghost");
    await wi.refresh("ghost");
    expect(logs.filter((l) => l.startsWith("error:") && l.includes("ghost"))).toHaveLength(2);
  });
});
