/** /v1/wolves/:name/prompts: the per-wolf prompt overrides over HTTP. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedEngine } from "./testing/scripted-engine.js";
import { WolfServer } from "./server.js";

const dirs: string[] = [];
const servers: WolfServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function boot(extra: Record<string, unknown> = {}) {
  const wolfHome = mkdtempSync(join(tmpdir(), "wolfd-prompts-"));
  dirs.push(wolfHome);
  const s = new WolfServer({ name: "w", wolfHome, conversation: new ScriptedEngine({ delayMs: 1, id: "900" }), ...extra });
  servers.push(s);
  await s.attach();
  return { wolfHome, url: `${await s.listen()}/v1/wolves/w/prompts` };
}
const send = (url: string, method: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** The current etag of a prompt: what a client sends as If-Match. */
const etagOf = async (url: string, id: string): Promise<{ "If-Match": string }> => ({ "If-Match": (await (await send(`${url}/${id}`, "GET")).json()).etag });

describe("wolfd /prompts", () => {
  it("requires If-Match on PUT and DELETE (400) and changes nothing without it", async () => {
    const { url, wolfHome } = await boot();
    for (const [method, body] of [
      ["PUT", { text: "mine" }],
      ["DELETE", undefined],
    ] as const) {
      const res = await send(`${url}/orchestrator-rules`, method, body);
      expect(res.status, method).toBe(400);
      expect((await res.json()).error.code).toBe("invalid_request");
    }
    expect(existsSync(join(wolfHome, "agent", "prompts"))).toBe(false);
  });

  it("lists the editable memory consolidation prompts with the reply contract the read-only twins carried", async () => {
    const { url } = await boot();
    const listed = await (await send(url, "GET")).json();
    for (const id of ["memory.consolidate-system", "memory.consolidate-user"]) {
      const entry = listed.prompts.find((p: { id: string }) => p.id === id);
      expect(entry, id).toMatchObject({ editable: true });
      expect(entry.contract, id).toContain("actions");
    }
  });

  it("lists the registry with the repo default, then serves an override, then resets it", async () => {
    const { url } = await boot();
    const listed = await (await send(url, "GET")).json();
    const rules = listed.prompts.find((p: { id: string }) => p.id === "orchestrator-rules");
    expect(rules).toMatchObject({ group: "Orchestrator", editable: true, source: "default" });
    expect(rules.text).toContain("You are the orchestrator");
    for (const id of ["new-work", "grilling", "to-spec", "to-tickets"]) {
      expect(listed.prompts.find((p: { id: string }) => p.id === id)).toMatchObject({ group: "Work creation", editable: true, source: "default" });
    }

    const put = await send(`${url}/orchestrator-rules`, "PUT", { text: "mine" }, { "If-Match": rules.etag });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ source: "override", text: "mine" });
    // The list keeps the built-in text next to an override, so a client can diff an edit against what a reset restores.
    const edited = (await (await send(url, "GET")).json()).prompts.find((p: { id: string }) => p.id === "orchestrator-rules");
    expect(edited).toMatchObject({ source: "override", text: "mine", defaultText: rules.text });

    const del = await send(`${url}/orchestrator-rules`, "DELETE", undefined, await etagOf(url, "orchestrator-rules"));
    expect(await del.json()).toMatchObject({ source: "default", etag: rules.etag });
  });

  it("answers 400 invalid_request with the missing and unknown placeholders for a memory prompt edit", async () => {
    const { url } = await boot();
    const got = await (await send(`${url}/memory.consolidate-user`, "GET")).json();
    expect(got).toMatchObject({ group: "memory", editable: true, source: "default" });
    const res = await send(`${url}/memory.consolidate-user`, "PUT", { text: "{{obsLines}} {{existingSection}} {{nope}}" }, { "If-Match": got.etag });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: { code: "invalid_request", details: { kind: "placeholder", missing: ["journeyBlock"], unknown: ["nope"] } },
    });
    expect((await (await send(`${url}/memory.consolidate-user`, "GET")).json()).source).toBe("default");
  });

  it("answers 412 precondition_failed for a stale etag and keeps the current text", async () => {
    const { url } = await boot();
    const first = await (await send(`${url}/orchestrator-rules`, "GET")).json();
    await send(`${url}/orchestrator-rules`, "PUT", { text: "one" }, { "If-Match": first.etag });
    const stale = await send(`${url}/orchestrator-rules`, "PUT", { text: "two" }, { "If-Match": first.etag });
    expect(stale.status).toBe(412);
    expect((await stale.json()).error.code).toBe("precondition_failed");
    expect((await (await send(`${url}/orchestrator-rules`, "GET")).json()).text).toBe("one");
  });

  it("answers 413 over the size cap, 404 for an unknown prompt, and writes atomically", async () => {
    const { url, wolfHome } = await boot();
    expect((await send(`${url}/orchestrator-rules`, "PUT", { text: "x".repeat(64 * 1024 + 1) }, await etagOf(url, "orchestrator-rules"))).status).toBe(413);
    expect((await send(`${url}/nope`, "PUT", { text: "x" }, { "If-Match": "any" })).status).toBe(404);
    expect(existsSync(join(wolfHome, "agent", "prompts"))).toBe(false);
    await send(`${url}/orchestrator-rules`, "PUT", { text: "ok" }, await etagOf(url, "orchestrator-rules"));
    expect(readdirSync(join(wolfHome, "agent", "prompts"))).toEqual(["orchestrator-rules.md"]);
  });

  it("lists the read-only prompts with source, user, scope and contract, and refuses to write them (403)", async () => {
    const { url, wolfHome } = await boot({
      promptBlocks: [{ id: "identity", label: "Identity", source: "/x/agent/AGENTS.md", text: "I am w" }],
      toolInfos: [{ name: "show_graph", description: "Show a graph.", extension: "wolfpack-objects" }],
    });
    const listed = (await (await send(url, "GET")).json()).prompts as Record<string, unknown>[];
    const byId = (id: string) => listed.find((p) => p.id === id);
    expect(byId("system.identity")).toMatchObject({
      editable: false,
      kind: "system-block",
      text: "I am w",
      file: "/x/agent/AGENTS.md",
      scope: "wolf",
      source: "default",
    });
    expect(byId("tool.show_graph")).toMatchObject({ editable: false, kind: "tool", text: "Show a graph." });
    expect(String((byId("pipeline.observer") as { contract: string }).contract)).toContain('"observations"');
    expect(byId("compaction.pi-durable-system")).toMatchObject({ kind: "compaction", editable: false });
    expect(byId("orchestrator-rules")).toMatchObject({ editable: true, kind: "editable", scope: "wolf" });
    const got = await send(`${url}/system.identity`, "GET");
    expect(got.status).toBe(200);
    for (const method of ["PUT", "DELETE"]) {
      expect((await send(`${url}/system.identity`, method, { text: "mine" })).status, method).toBe(403);
      expect((await send(`${url}/pipeline.observer`, method, { text: "mine" })).status, method).toBe(403);
    }
    expect(existsSync(join(wolfHome, "agent", "prompts"))).toBe(false);
  });

  it("lists the helper profiles and standards as editable per-wolf prompts, edits a profile over HTTP, answers 400 for bad frontmatter, and flags a project override", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "wolfd-ws-"));
    dirs.push(workspace);
    mkdirSync(join(workspace, ".pi", "agents"), { recursive: true });
    writeFileSync(join(workspace, ".pi", "agents", "scout.md"), "---\nname: scout\n---\nproject scout");
    const { url, wolfHome } = await boot({ workspace });
    const listed = (await (await send(url, "GET")).json()).prompts as Record<string, unknown>[];
    const ids = listed.filter((p) => p.editable).map((p) => p.id);
    for (const id of ["investigator", "planner", "researcher", "reviewer", "scout", "visualizer", "worker"]
      .map((n) => `agent.${n}`)
      .concat(["git", "testing", "verify-ui"].map((n) => `standard.${n}`)))
      expect(ids).toContain(id);
    const worker = listed.find((p) => p.id === "agent.worker");
    expect(worker).toMatchObject({ group: "Helper profiles", scope: "wolf", source: "default" });
    expect(String(worker?.applies)).toContain("next subagent");
    expect(listed.find((p) => p.id === "agent.scout")).toMatchObject({ projectOverride: true });
    expect(worker).toMatchObject({ projectOverride: false });

    const good = "---\nname: worker\ndescription: mine\n---\nbody";
    expect((await send(`${url}/agent.worker`, "PUT", { text: good }, await etagOf(url, "agent.worker"))).status).toBe(200);
    const bad = await send(`${url}/agent.worker`, "PUT", { text: "---\nname: nope\n---\nx" }, await etagOf(url, "agent.worker"));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.message).toContain('frontmatter name must be "worker"');
    expect(readFileSync(join(wolfHome, "agent", "agents", "worker.md"), "utf8")).toBe(good);
    expect((await send(`${url}/agent.worker`, "DELETE", undefined, await etagOf(url, "agent.worker"))).status).toBe(200);
    expect(existsSync(join(wolfHome, "agent", "agents", "worker.md"))).toBe(false);
    expect(readdirSync(join(wolfHome, "agent", ".backups", "agents"))).toHaveLength(1);
  });

  it("edits the identity in agent/AGENTS.md with a backup on PUT and DELETE, and flags an inline wolf.yaml identity that wins", async () => {
    const { wolfHome, url } = await boot();
    mkdirSync(join(wolfHome, "agent"), { recursive: true });
    writeFileSync(join(wolfHome, "agent", "AGENTS.md"), "I am w.");
    const got = await (await send(`${url}/identity`, "GET")).json();
    expect(got).toMatchObject({ editable: true, text: "I am w.", source: "override" });
    expect(got.inlineIdentity).toBeUndefined();
    expect(got.hasOriginal).toBe(false); // nothing edited from the console yet: nothing to restore
    expect((await send(`${url}/identity`, "PUT", { text: "I am w2." }, { "If-Match": got.etag })).status).toBe(200);
    expect(readFileSync(join(wolfHome, "agent", "AGENTS.md"), "utf8")).toBe("I am w2.");
    expect((await (await send(`${url}/identity`, "GET")).json()).hasOriginal).toBe(true);
    expect((await (await send(`${url}/orchestrator-rules`, "GET")).json()).hasOriginal).toBeUndefined();
    const del = await send(`${url}/identity`, "DELETE", undefined, await etagOf(url, "identity"));
    expect(await del.json()).toMatchObject({ text: "I am w." });
    expect(readdirSync(join(wolfHome, "agent", ".backups", "identity")).sort()).toHaveLength(3); // two timestamped backups and the pristine original

    const other = await boot({ identityFile: "/elsewhere/ME.md" });
    expect(await (await send(`${other.url}/identity`, "GET")).json()).toMatchObject({ inlineIdentity: "/elsewhere/ME.md" });
  });
});
