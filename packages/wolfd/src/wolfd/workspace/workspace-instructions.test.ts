import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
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
  it("applies rules an older wolfd cached among the standards while the hub is down", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "wi-"));
    await new WorkspaceInstructions({ client: stub(() => ({ instructions: null, standards: [] })), cacheDir }).refresh("ranger");
    const file = join(cacheDir, readdirSync(cacheDir)[0]!);
    writeFileSync(file, JSON.stringify({ standards: { rules: "Ask first." } }));
    const down = stub(() => {
      throw new Error("down");
    });
    const state = await new WorkspaceInstructions({ client: down, cacheDir }).refresh("ranger");
    expect(state.rules).toBe("Ask first.");
    expect(state.standards).toEqual({});
  });

  const setup = (client: InstructionsClient, cacheDir = mkdtempSync(join(tmpdir(), "wi-"))) => {
    const logs: string[] = [];
    return { cacheDir, logs, wi: new WorkspaceInstructions({ client, cacheDir, log: (l) => logs.push(l) }) };
  };

  it("stays dirty when a change is announced while a refresh is out, and ends on the newer answer", async () => {
    const answers: ((v: unknown) => void)[] = [];
    const client: InstructionsClient = { workspaces: { instructionsList: () => new Promise((r) => void answers.push(r as never)) } };
    const { wi } = setup(client);
    const answer = (n: number, text: string) => answers[n]!({ instructions: doc("instructions", n + 1, text), standards: [] });
    const first = wi.refresh("ranger");
    await expect.poll(() => answers.length).toBe(1);
    wi.onChanged({ workspace: "ranger", name: "instructions", revision: 2, deleted: false });
    const second = wi.refresh("ranger");
    if (answers[1]) answer(1, "new");
    answer(0, "old");
    await first;
    expect(wi.isDirty("ranger")).toBe(true);
    await expect.poll(() => answers.length).toBe(2);
    answer(1, "new");
    await second;
    expect(wi.snapshot("ranger").instructions?.text).toBe("new");
    expect(wi.isDirty("ranger")).toBe(false);
  });

  it("asks the hub once when a refresh that already covers every announced change is out", async () => {
    let calls = 0;
    const { wi } = setup(stub(() => (calls++, { instructions: null, standards: [] })));
    wi.onChanged({ workspace: "ranger", name: "instructions", revision: 2, deleted: false });
    const first = wi.refresh("ranger");
    await Promise.resolve();
    await Promise.all([first, wi.refresh("ranger")]);
    expect(calls).toBe(1);
  });

  it("gives up a fetch that hangs once a change is announced, and answers with the newer one", async () => {
    let calls = 0;
    const client: InstructionsClient = {
      workspaces: {
        instructionsList: (_, o) =>
          ++calls > 1
            ? Promise.resolve({ instructions: doc("instructions", 2, "new"), standards: [] })
            : new Promise((_r, reject) => o!.signal!.addEventListener("abort", () => reject(new Error("aborted")))),
      },
    };
    const { wi } = setup(client);
    const hung = wi.refresh("ranger");
    await expect.poll(() => calls).toBe(1);
    wi.onChanged({ workspace: "ranger", name: "instructions", revision: 2, deleted: false });
    expect((await hung).instructions?.text).toBe("new");
  });

  it("writes nothing once closed, also for an answer that was already on its way", async () => {
    let answer!: (v: unknown) => void;
    const client: InstructionsClient = { workspaces: { instructionsList: () => new Promise((r) => void (answer = r as never)) } };
    const { wi, cacheDir } = setup(client);
    const out = wi.refresh("ranger");
    await expect.poll(() => typeof answer).toBe("function");
    wi.close();
    answer({ instructions: doc("instructions", 1, "late"), standards: [] });
    await out;
    expect(readdirSync(cacheDir)).toEqual([]);
  });

  it("fetches the hub docs, skipping deleted ones, and snapshots them", async () => {
    const { wi } = setup(stub(() => ({ instructions: doc("instructions", 3, "Be kind"), standards: [doc("testing", 1, "T"), doc("git", 2, "G", true)] })));
    const r = await wi.refresh("ranger");
    expect(r).toEqual({ instructions: { text: "Be kind", revision: 3 }, standards: { testing: "T" }, stale: false, source: "hub" });
    expect(wi.snapshot("ranger")).toEqual(r);
  });

  it("keeps the rules apart from the standards, also from the cache, and counts blank rules as none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wi-"));
    const up = setup(
      stub(() => ({ instructions: null, standards: [doc("rules", 1, "Small changes."), doc("testing", 1, "T")] })),
      dir,
    );
    expect(await up.wi.refresh("ranger")).toMatchObject({ rules: "Small changes.", standards: { testing: "T" } });
    expect((await up.wi.refresh("ranger")).standards).toEqual({ testing: "T" });
    const down = setup(
      stub(() => {
        throw new Error("down");
      }),
      dir,
    );
    expect(await down.wi.refresh("ranger")).toMatchObject({ rules: "Small changes.", standards: { testing: "T" }, source: "cache" });
    const blank = await setup(stub(() => ({ instructions: null, standards: [doc("rules", 2, "  \n")] }))).wi.refresh("ranger");
    expect(blank).toEqual({ standards: {}, stale: false, source: "hub" });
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

  it("never serves cached rules again once the hub has refused access", async () => {
    let fail = "";
    const client: InstructionsClient = {
      workspaces: {
        instructionsList: async () => {
          if (fail) throw Object.assign(new Error("no"), { code: fail });
          return { instructions: null, standards: [doc("rules", 1, "R")] } as never;
        },
      },
    };
    const dir = mkdtempSync(join(tmpdir(), "wi-"));
    const { wi } = setup(client, dir);
    await wi.refresh("ranger");
    fail = "forbidden";
    await wi.refresh("ranger");
    fail = "down";
    expect((await wi.refresh("ranger")).rules).toBeUndefined();
    expect((await setup(client, dir).wi.refresh("ranger")).rules).toBeUndefined();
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

  it("logs a clear error once when the hub has no workspace with that id", async () => {
    const { wi, logs } = setup(
      stub(() => {
        throw Object.assign(new Error("nope"), { code: "not_found" });
      }),
    );
    await wi.refresh("ghost");
    await wi.refresh("ghost");
    expect(logs.filter((l) => l.startsWith("error:") && l.includes("ghost"))).toHaveLength(1);
  });
});
