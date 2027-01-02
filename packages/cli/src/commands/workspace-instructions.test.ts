import { existsSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { V1ClientError, type V1Api } from "@wolfpack/client";
import { instructionsPull, instructionsPush, instructionsSeed } from "./workspace-instructions.js";
import type { SdkDeps } from "./sdk-groups.js";

const io = { json: false, yes: false };
const tmp = () => mkdtempSync(join(tmpdir(), "wsinstr-"));

/** A fake hub holding docs by name; puts check basedOnRevision like the real route (409 conflict when stale). */
function hub(docs: Record<string, { text: string; revision: number }>, source = "repo") {
  const puts: { name: string; based: number }[] = [];
  const updates: unknown[] = [];
  const meta = (name: string, withText: boolean) => ({
    name,
    revision: docs[name]!.revision,
    updatedAt: "",
    updatedBy: "o",
    deleted: false,
    bytes: 1,
    ...(withText ? { text: docs[name]!.text } : {}),
  });
  const client = {
    workspaces: {
      get: async () => ({ instructionsSource: source }),
      update: async (a: unknown) => {
        updates.push(a);
        return {};
      },
      instructionsList: async (a: { query?: { text?: string } }) => ({
        instructions: docs.instructions ? meta("instructions", !!a.query?.text) : null,
        standards: Object.keys(docs)
          .filter((n) => n !== "instructions")
          .map((n) => meta(n, !!a.query?.text)),
      }),
      instructionsGet: async (a: { path: { name: string } }) =>
        docs[a.path.name] ? meta(a.path.name, true) : { name: a.path.name, deleted: true, text: "", revision: 9 },
      instructionsDelete: async (a: { path: { name: string }; query: { basedOnRevision: number } }) => {
        const n = a.path.name,
          cur = docs[n]?.revision ?? 0;
        puts.push({ name: n, based: a.query.basedOnRevision });
        if (a.query.basedOnRevision !== cur) throw new V1ClientError("conflict", "stale", { revision: cur }, undefined, 409);
        delete docs[n];
        return { revision: cur + 1 };
      },
      instructionsPut: async (a: { path: { name: string }; body: { text: string; basedOnRevision: number } }) => {
        const n = a.path.name,
          cur = docs[n]?.revision ?? 0;
        puts.push({ name: n, based: a.body.basedOnRevision });
        if (a.body.basedOnRevision !== cur) throw new V1ClientError("conflict", "stale", { revision: cur }, undefined, 409);
        docs[n] = { text: a.body.text, revision: cur + 1 };
        return { revision: cur + 1 };
      },
    },
  } as unknown as V1Api;
  const out: string[] = [];
  const d = { client, ops: {} as never, hub: { baseUrl: "http://h" }, write: (s: string) => out.push(s), confirm: async () => true } as SdkDeps;
  return { d, out, puts, updates };
}

describe("workspace instructions", () => {
  it("pull writes instructions.md, standards and a state file of revisions", async () => {
    const { d } = hub({ instructions: { text: "I", revision: 3 }, testing: { text: "T", revision: 2 } });
    const dir = tmp();
    await instructionsPull(d, io, "ws", dir);
    expect(readFileSync(join(dir, "instructions.md"), "utf8")).toBe("I");
    expect(readFileSync(join(dir, "standards", "testing.md"), "utf8")).toBe("T");
    expect(JSON.parse(readFileSync(join(dir, ".state.json"), "utf8"))).toEqual({ instructions: 3, testing: 2 });
  });

  it("pull refuses to overwrite a locally edited doc, listing it, unless forced", async () => {
    const { d } = hub({ instructions: { text: "I", revision: 3 }, testing: { text: "T", revision: 2 } });
    const dir = tmp();
    await instructionsPull(d, io, "ws", dir);
    writeFileSync(join(dir, "standards", "testing.md"), "mine");
    await expect(instructionsPull(d, io, "ws", dir)).rejects.toThrow(/testing/);
    expect(readFileSync(join(dir, "standards", "testing.md"), "utf8")).toBe("mine");
    await instructionsPull(d, io, "ws", dir, true);
    expect(readFileSync(join(dir, "standards", "testing.md"), "utf8")).toBe("T");
  });

  it("never recreates a document deleted on the hub, and keeps a locally edited copy", async () => {
    const docs = { instructions: { text: "I", revision: 3 }, rules: { text: "R", revision: 1 }, testing: { text: "T", revision: 2 } };
    const { d, out } = hub(docs);
    const dir = tmp();
    await instructionsPull(d, io, "ws", dir);
    writeFileSync(join(dir, "standards", "testing.md"), "mine");
    delete (docs as Partial<typeof docs>).rules;
    delete (docs as Partial<typeof docs>).testing;
    await instructionsPull(d, io, "ws", dir);
    expect(existsSync(join(dir, "rules.md"))).toBe(false);
    expect(readFileSync(join(dir, "standards", "testing.md"), "utf8")).toBe("mine");
    await instructionsPush(d, io, "ws", dir);
    expect(Object.keys(docs)).toEqual(["instructions"]);
    expect(out.join("")).toContain("testing skipped: it was deleted on the hub");
  });

  it("does not recreate a document deleted by push and edited locally, after a pull", async () => {
    const docs = { rules: { text: "R", revision: 1 } };
    const { d } = hub(docs);
    const dir = tmp();
    await instructionsPull(d, io, "ws", dir);
    await instructionsPush(d, io, "ws", dir, "rules");
    writeFileSync(join(dir, "rules.md"), "mine");
    await instructionsPull(d, io, "ws", dir);
    await instructionsPush(d, io, "ws", dir);
    expect(Object.keys(docs)).toEqual([]);
  });

  it("push on a 409 prints a hub-vs-local diff, skips that doc and keeps its recorded revision", async () => {
    const { d, out } = hub({ testing: { text: "hub line", revision: 5 } });
    const dir = tmp();
    mkdirSync(join(dir, "standards"));
    writeFileSync(join(dir, "standards", "testing.md"), "local line");
    writeFileSync(join(dir, ".state.json"), JSON.stringify({ testing: 4 }));
    await instructionsPush(d, io, "ws", dir);
    expect(out.join("")).toContain("- hub line");
    expect(out.join("")).toContain("+ local line");
    expect(JSON.parse(readFileSync(join(dir, ".state.json"), "utf8"))).toEqual({ testing: 4 });
  });

  it("push --delete sends the recorded revision and drops it from state; a stale revision is a 409 that keeps state", async () => {
    const { d, puts } = hub({ git: { text: "g", revision: 4 } });
    const dir = tmp();
    writeFileSync(join(dir, ".state.json"), JSON.stringify({ git: 4, testing: 2 }));
    await instructionsPush(d, io, "ws", dir, "Git");
    expect(puts).toEqual([{ name: "git", based: 4 }]);
    expect(JSON.parse(readFileSync(join(dir, ".state.json"), "utf8"))).toEqual({ testing: 2 });

    const stale = hub({ testing: { text: "t", revision: 9 } });
    await expect(instructionsPush(stale.d, io, "ws", dir, "testing")).rejects.toMatchObject({ status: 409 });
    expect(JSON.parse(readFileSync(join(dir, ".state.json"), "utf8"))).toEqual({ testing: 2 });
  });

  it("push lower-cases standard file names and sends a new doc with revision 0", async () => {
    const { d, puts } = hub({});
    const dir = tmp();
    mkdirSync(join(dir, "standards"));
    writeFileSync(join(dir, "standards", "Git.md"), "g");
    await instructionsPush(d, io, "ws", dir);
    expect(puts).toEqual([{ name: "git", based: 0 }]);
    expect(JSON.parse(readFileSync(join(dir, ".state.json"), "utf8"))).toEqual({ git: 1 });
  });

  it("seed puts only docs missing on the hub, lower-casing standard names, and reports the rest as skipped", async () => {
    const { d, puts, out } = hub({ testing: { text: "keep", revision: 1 } });
    const root = tmp();
    mkdirSync(join(root, "packages", "agents", "standards"), { recursive: true });
    writeFileSync(join(root, "AGENTS.md"), "A");
    writeFileSync(join(root, "packages", "agents", "standards", "testing.md"), "new");
    writeFileSync(join(root, "packages", "agents", "standards", "GIT.md"), "g");
    await instructionsSeed(d, io, "ws", root);
    expect(puts).toEqual([
      { name: "instructions", based: 0 },
      { name: "git", based: 0 },
    ]);
    expect(out.join("")).toContain("testing: already on the hub, skipped");
  });

  it("seed takes a project standard over the shipped one, and the shipped one when the project has none", async () => {
    const { d } = hub({});
    const texts: Record<string, string> = {};
    (d.client.workspaces as { instructionsPut: unknown }).instructionsPut = async (a: { path: { name: string }; body: { text: string } }) => {
      texts[a.path.name] = a.body.text;
      return { revision: 1 };
    };
    const root = tmp();
    mkdirSync(join(root, "packages", "agents", "standards"), { recursive: true });
    mkdirSync(join(root, ".pi", "standards"), { recursive: true });
    writeFileSync(join(root, "packages", "agents", "standards", "verify-ui.md"), "shipped ui");
    writeFileSync(join(root, "packages", "agents", "standards", "git.md"), "shipped git");
    writeFileSync(join(root, ".pi", "standards", "verify-ui.md"), "project ui");
    await instructionsSeed(d, io, "ws", root);
    expect(texts).toEqual({ "verify-ui": "project ui", git: "shipped git" });
  });

  it("push skips symlinked docs with a warning", async () => {
    const { d, puts, out } = hub({});
    const dir = tmp();
    const outside = join(tmp(), "secret.md");
    writeFileSync(outside, "secret");
    writeFileSync(join(dir, "instructions.md"), "ok");
    mkdirSync(join(dir, "standards"));
    symlinkSync(outside, join(dir, "standards", "leak.md"));
    await instructionsPush(d, io, "ws", dir);
    expect(puts).toEqual([{ name: "instructions", based: 0 }]);
    expect(out.join("")).toContain("leak.md");
  });

  it("seed reports a 409 on a doc as skipped and continues", async () => {
    const h = hub({});
    const put = h.d.client.workspaces.instructionsPut as (a: { path: { name: string } }) => Promise<unknown>;
    (h.d.client.workspaces as { instructionsPut: unknown }).instructionsPut = async (a: { path: { name: string } }) => {
      if (a.path.name === "instructions") throw new V1ClientError("conflict", "exists", {}, undefined, 409);
      return put(a);
    };
    const root = tmp();
    mkdirSync(join(root, "packages", "agents", "standards"), { recursive: true });
    writeFileSync(join(root, "AGENTS.md"), "A");
    writeFileSync(join(root, "packages", "agents", "standards", "git.md"), "g");
    await instructionsSeed(h.d, io, "ws", root);
    expect(h.out.join("")).toContain("instructions: skipped (exists on hub)");
    expect(h.puts).toEqual([{ name: "git", based: 0 }]);
  });

  it("push mirrors a folder workspace.yaml to instructionsSource hub", async () => {
    const { d, updates } = hub({}, "repo");
    const root = tmp();
    writeFileSync(
      join(root, "workspace.yaml"),
      "version: 1\nname: ws\nadapter: { kind: folder, config: { instructions: hub } }\nkinds:\n  - { name: epic, role: deliverable }\n  - { name: chore, role: unit, parents: [epic], needsCriteria: true }\nstages:\n  - { name: todo, phase: open }\n  - { name: doing, phase: active }\n  - { name: finished, phase: done }\n  - { name: dropped, phase: closed }\n",
    );
    const dir = join(root, "x");
    mkdirSync(dir);
    const cwd = process.cwd();
    process.chdir(root);
    try {
      await instructionsPush(d, io, "ws", dir);
    } finally {
      process.chdir(cwd);
    }
    expect(updates).toEqual([{ path: { id: "ws" }, body: { settings: { instructionsSource: "hub" } } }]);
  });
});

describe("workspace rules", () => {
  it("travel as rules.md through pull and push, and seed never writes them", async () => {
    const docs: Record<string, { text: string; revision: number }> = { rules: { text: "Small changes.", revision: 2 } };
    const h = hub(docs);
    const dir = tmp();
    await instructionsPull(h.d, io, "ranger", dir);
    expect(readFileSync(join(dir, "rules.md"), "utf8")).toBe("Small changes.");
    writeFileSync(join(dir, "rules.md"), "One change each.");
    mkdirSync(join(dir, "standards"), { recursive: true });
    writeFileSync(join(dir, "standards", "rules.md"), "stray");
    await instructionsPush(h.d, io, "ranger", dir);
    expect(docs.rules).toEqual({ text: "One change each.", revision: 3 });

    const fresh: Record<string, { text: string; revision: number }> = {};
    const root = tmp();
    mkdirSync(join(root, "packages", "agents", "standards"), { recursive: true });
    writeFileSync(join(root, "packages", "agents", "standards", "rules.md"), "not the owner's");
    writeFileSync(join(root, "packages", "agents", "standards", "git.md"), "git");
    await instructionsSeed(hub(fresh).d, io, "ranger", root);
    expect(Object.keys(fresh)).toEqual(["git"]);
  });
});
