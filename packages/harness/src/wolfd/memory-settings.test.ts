/** GET/PATCH /v1/wolves/:name/memory/settings over wolfd: view, strict patch, wolf.yaml round trip. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ScriptedEngine } from "./scripted-engine.js";
import { WolfServer } from "./server.js";

const dirs: string[] = [];
const servers: WolfServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function boot(yaml: string) {
  const home = mkdtempSync(join(tmpdir(), "wolfd-memset-"));
  dirs.push(home);
  const configFile = join(home, "wolf.yaml");
  writeFileSync(configFile, yaml);
  const s = new WolfServer({ name: "w", den: join(home, "den"), conversation: new ScriptedEngine({ delayMs: 1, id: "1" }), configFile, wolfHome: home });
  servers.push(s);
  await s.attach();
  const url = `${await s.listen()}/v1/wolves/w/memory/settings`;
  return { url, configFile };
}
const patch = (url: string, body: unknown) => fetch(url, { method: "PATCH", body: JSON.stringify(body) });

describe("memory settings route", () => {
  it("reads an old wolf.yaml with today's numbers, source per setting, and the fixed rows", async () => {
    const { url } = await boot("name: w\nmemory:\n  consolidation:\n    threshold: 500\n");
    const v = await (await fetch(url)).json();
    expect(v.consolidate.threshold).toMatchObject({ value: 500, default: 20000, source: "wolf.yaml" });
    expect(v.consolidate.poolTarget).toMatchObject({ value: 10000, source: "default" });
    expect(v.consolidate.trigger.value).toBe("hybrid");
    expect(v.consolidate.send.value).toBe("changed+index");
    expect(v.observe.value).toBe(true);
    expect(v.promote).toMatchObject({ auto: { value: false }, dailyPass: true });
    expect(v.budget).toEqual({ value: null, source: "pack" });
  });

  it("refuses an unknown field and `send` by name, writing nothing", async () => {
    const { url, configFile } = await boot("name: w\n");
    for (const [body, field] of [[{ nope: 1 }, "nope"], [{ consolidate: { send: "all" } }, "send"]] as const) {
      const r = await patch(url, body);
      expect(r.status).toBe(400);
      expect(JSON.stringify(await r.json())).toContain(field);
    }
    expect(readFileSync(configFile, "utf8")).toBe("name: w\n");
  });

  it("a valid patch lands in wolf.yaml, reads back, and says it applies on restart", async () => {
    const { url, configFile } = await boot("name: w\n");
    const r = await patch(url, { observe: false, consolidate: { threshold: 900 }, record: { mode: "fold" }, promote: { auto: true } });
    expect(r.status).toBe(200);
    expect((await r.json()).appliesOn).toBe("restart");
    const text = readFileSync(configFile, "utf8");
    expect(text).toContain("observe: false");
    expect(text).toContain("threshold: 900");
    const v = await (await fetch(url)).json();
    expect([v.observe.value, v.consolidate.threshold.value, v.record.mode.value, v.promote.auto.value]).toEqual([false, 900, "fold", true]);
  });
});
