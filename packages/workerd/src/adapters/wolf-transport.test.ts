import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiWolfNames, resetWolfTransportWarnings, wolfTransport } from "./wolf-transport.js";

let root = "";
afterEach(() => {
  resetWolfTransportWarnings();
  if (root) rmSync(root, { recursive: true, force: true });
  root = "";
});
function wolf(name: string, models?: string) {
  root ||= mkdtempSync(join(tmpdir(), "transport-"));
  mkdirSync(join(root, name), { recursive: true });
  if (models !== undefined) writeFileSync(join(root, name, "models.json"), models);
  return { file: join(root, name, "wolf.yaml"), identity: { name } } as never;
}

describe("wolfTransport", () => {
  it("gives built-in tiers the key whatever the stored transport says, and warns once when the stored transport says plugin", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tiers = { tiers: { main: { piProvider: "anthropic" } } };
    expect(wolfTransport(wolf("a", JSON.stringify(tiers)), {})).toBe("api");
    expect(wolfTransport(wolf("b"), {})).toBe("api");
    expect(wolfTransport(wolf("c", "{not json"), {})).toBe("api");
    expect(warn).not.toHaveBeenCalled();
    const legacy = wolf("d", JSON.stringify({ transport: "subscription", ...tiers }));
    expect(wolfTransport(legacy, {})).toBe("api");
    expect(wolfTransport(legacy, {})).toBe("api");
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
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

describe("wolfTransport with an unreadable plug-in manifest", () => {
  it("gives the wolf the key and warns once per plug-in dir", () => {
    root ||= mkdtempSync(join(tmpdir(), "transport-"));
    const plugins = join(root, "plugins");
    mkdirSync(join(plugins, "broken"), { recursive: true });
    writeFileSync(join(plugins, "broken", "package.json"), "{not json");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const w = {
      ...(wolf("q", JSON.stringify({ transport: "plugin", tiers: { main: { piProvider: "acme-llm" } } })) as object),
      plugins: ["broken", "missing"],
    } as never;
    expect(wolfTransport(w, { WOLFPACK_PLUGINS_DIR: plugins })).toBe("api");
    expect(wolfTransport(w, { WOLFPACK_PLUGINS_DIR: plugins })).toBe("api");
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("manifest"))).toHaveLength(2);
    warn.mockRestore();
  });
});

describe("apiWolfNames", () => {
  it("lists only the API-key wolves, which are the only ones a saved Anthropic key restarts", () => {
    const wolves = [wolf("metered", '{"transport":"api"}'), wolf("unknown")];
    expect(apiWolfNames(wolves, {})).toEqual(["metered", "unknown"]);
  });
});
