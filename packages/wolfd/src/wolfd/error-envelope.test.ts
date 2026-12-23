/** The v1 error envelope wolfd answers: status per code, a requestId in the body and Retry-After when the refusal carries a wait. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GraduationError, registerGraduationActions, unregisterGraduationActions, type GraduationActions } from "../memory/actions.js";
import { ScriptedEngine } from "./testing/scripted-engine.js";
import { WolfServer } from "./server.js";

let den: string | undefined;
let server: WolfServer | undefined;
let actions: GraduationActions | undefined;
afterEach(async () => {
  await server?.close();
  if (den && actions) unregisterGraduationActions(den, actions);
  if (den) rmSync(den, { recursive: true, force: true });
  den = server = actions = undefined;
});

async function boot(extra: Record<string, unknown> = {}): Promise<string> {
  den = mkdtempSync(join(tmpdir(), "wolfd-err-"));
  const configFile = join(den, "wolf.yaml");
  writeFileSync(configFile, "version: 2\n");
  server = new WolfServer({
    name: "w",
    den,
    wolfHome: den,
    configFile,
    env: {},
    conversation: new ScriptedEngine({ delayMs: 1, id: "900" }),
    work: { endpoint: "http://127.0.0.1:1", token: "t" },
    ...extra,
  });
  await server.attach();
  return server.listen();
}

describe("wolfd error envelope", () => {
  it("answers not_ready as 422 with the v1 code (it was 409 before the envelope)", async () => {
    const url = await boot();
    actions = {
      observations: async () => {
        throw new GraduationError("not_ready", "item is not shipped");
      },
    } as unknown as GraduationActions;
    registerGraduationActions(den!, actions);
    const res = await fetch(`${url}/v1/wolves/w/work/work-wolfpack-abc1234/graduate/observations`);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { code: "not_ready", message: "item is not shipped" } });
  });

  it("puts a requestId in the body and Retry-After in the headers when the refusal has a wait", async () => {
    const url = await boot({ restart: () => undefined, uptimeMs: () => 10_000 });
    const res = await fetch(`${url}/v1/wolves/w/settings/restart`, { method: "POST" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("50");
    expect((await res.json()).error.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
