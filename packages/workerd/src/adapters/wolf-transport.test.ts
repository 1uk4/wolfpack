import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { apiWolfNames, wolfTransport } from "./wolf-transport.js";

let root = "";
afterEach(() => root && rmSync(root, { recursive: true, force: true }));
function wolf(name: string, models?: string) {
  root ||= mkdtempSync(join(tmpdir(), "transport-"));
  mkdirSync(join(root, name), { recursive: true });
  if (models !== undefined) writeFileSync(join(root, name, "models.json"), models);
  return { file: join(root, name, "wolf.yaml"), identity: { name } } as never;
}

describe("wolfTransport", () => {
  it("reads models.json beside wolf.yaml; the wolf's own transport beats WOLF_TRANSPORT, which is only a fallback; anything undeterminable is plugin", () => {
    expect(wolfTransport(wolf("a", '{"transport":"api"}'), {})).toBe("api");
    expect(wolfTransport(wolf("b", '{"transport":"plugin"}'), {})).toBe("plugin");
    expect(wolfTransport(wolf("c", '{"transport":"api"}'), { WOLF_TRANSPORT: "subscription" })).toBe("api");
    expect(wolfTransport(wolf("c2", '{"transport":"plugin"}'), { WOLF_TRANSPORT: "api" })).toBe("plugin");
    expect(wolfTransport(wolf("d"), { WOLF_TRANSPORT: "api" })).toBe("api");
    expect(wolfTransport(wolf("e"), {})).toBe("plugin");
    expect(wolfTransport(wolf("f", "{not json"), {})).toBe("plugin");
    expect(wolfTransport(wolf("g", '{"transport":"openrouter"}'), {})).toBe("plugin");
  });
});

describe("wolfTransport with a plug-in provider", () => {
  it("is plugin (no Pack key) when every tier runs on a provider of an enabled plug-in that declares ownCredentials; one built-in tier keeps it api", () => {
    root ||= mkdtempSync(join(tmpdir(), "transport-"));
    const plugins = join(root, "plugins");
    mkdirSync(join(plugins, "acme"), { recursive: true });
    writeFileSync(join(plugins, "acme", "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, providers: ["acme-llm"], ownCredentials: true } }));
    mkdirSync(join(plugins, "plain"), { recursive: true });
    writeFileSync(join(plugins, "plain", "package.json"), JSON.stringify({ wolfpack: { apiVersion: 1, providers: ["plain-llm"] } }));
    const tiers = (...p: string[]) =>
      JSON.stringify({ transport: "api", tiers: { main: { piProvider: p[0] }, smart: { piProvider: p[1] ?? p[0] }, fast: { piProvider: p[2] ?? p[0] } } });
    const env = { WOLFPACK_PLUGINS_DIR: plugins };
    const w = (name: string, models: string, pl: string[]) => ({ ...(wolf(name, models) as object), plugins: pl }) as never;
    expect(wolfTransport(w("p1", tiers("acme-llm"), ["acme"]), env)).toBe("plugin");
    expect(wolfTransport(w("p2", tiers("acme-llm", "anthropic"), ["acme"]), env)).toBe("api");
    expect(wolfTransport(w("p3", tiers("plain-llm"), ["plain"]), env)).toBe("api");
  });
});

describe("apiWolfNames", () => {
  it("lists only the API-key wolves, which are the only ones a saved Anthropic key restarts", () => {
    const wolves = [wolf("bridge", '{"transport":"plugin"}'), wolf("metered", '{"transport":"api"}'), wolf("unknown")];
    expect(apiWolfNames(wolves, {})).toEqual(["metered"]);
  });
});
