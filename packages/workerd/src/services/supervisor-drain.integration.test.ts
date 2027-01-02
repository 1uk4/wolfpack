// wolfpack-test: no-cache
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_COMMAND, makeWolves, until } from "../testing/helpers.js";
import { Supervisor } from "./supervisor.js";

const WOLFD = fileURLToPath(new URL("../../../wolfd/dist/bin/wolfd.js", import.meta.url));

let sups: Supervisor[] = [];
let root = "";
afterEach(async () => {
  for (const s of sups.reverse()) await s.stop();
  sups = [];
  if (root) rmSync(root, { recursive: true, force: true });
});

async function supervise(wolves: ReturnType<typeof makeWolves>["wolves"], command: string[], env: NodeJS.ProcessEnv, lines: string[] = []) {
  const sup = new Supervisor({ wolves, command, transport: "socket", env, backoff: { baseMs: 100 }, log: (l) => lines.push(l) });
  sups.push(sup);
  sup.start();
  await sup.whenSettled();
  return sup;
}

const request = { id: "u1", hold: "all", leaseSeconds: 60 } as const;

describe("Supervisor draining a wolf", { timeout: 60_000 }, () => {
  it("drains and releases a real wolfd over its socket, and leaves one it adopted alone", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    appendFileSync(m.wolves[0]!.file, `cwd: ${root}\n`);
    const tier = { model: "claude-haiku-5-5", modelSource: "default", provider: "anthropic", piModel: "anthropic/claude-haiku-5-5" };
    const models = join(root, "models.json");
    writeFileSync(
      models,
      JSON.stringify({
        location: "local",
        transport: "api",
        transportSource: "default",
        tiers: { main: tier, smart: tier, fast: tier },
        steps: {},
        warnings: [],
      }),
    );
    const env = {
      HOME: root,
      PATH: "/usr/bin:/bin",
      WOLFPACK_MODELS_FILE: models,
      WOLFPACK_ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
      ANTHROPIC_API_KEY: "test-only",
      WOLFPACK_SUBAGENT_SLOTS: join(root, "slots"),
    };
    const lines: string[] = [];
    const owner = await supervise(m.wolves, [process.execPath, WOLFD], env, lines);

    expect(await owner.wolfDrain("alpha", request)).toMatchObject({ draining: true, id: "u1", hold: "all", state: "drained", waiting: [] });
    const next = await supervise(m.wolves, [process.execPath, WOLFD], env);
    expect(next.status()[0]!.adopted).toBe(true);
    await next.wolfUndrain("alpha", "someone-else");
    expect(await owner.wolfDrain("alpha", { ...request, hold: "loops" })).toMatchObject({ draining: true, id: "u1" });
    expect(await next.wolfDrain("alpha", { ...request, id: "u2" })).toBe("unsupported");
    await owner.wolfUndrain("alpha", "u1");
    const url = owner.upstream("alpha")!.slice("unix:".length);
    expect(await drainStatus(url)).toEqual({ draining: false });

    await next.stop();
    await owner.wolfDrain("alpha", { ...request, id: "u3" });
    await owner.restartWolf("alpha");
    await until(() => owner.status()[0]!.state === "online", 30_000, "back online");
    await new Promise((r) => setTimeout(r, 500));
    expect(lines.filter((l) => l.includes("spawned pid"))).toHaveLength(2);
    expect(await drainStatus(owner.upstream("alpha")!.slice("unix:".length))).toEqual({ draining: false });
  });

  it("reports a wolfd without the route as unsupported", async () => {
    const m = makeWolves("alpha");
    root = m.root;
    const sup = await supervise(m.wolves, FAKE_COMMAND, { ...process.env });
    expect(await sup.wolfDrain("alpha", request)).toBe("unsupported");
  });
});

function drainStatus(socketPath: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    get({ socketPath, path: "/v1/wolves/alpha/drain" }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve(JSON.parse(body)));
    }).on("error", reject);
  });
}
