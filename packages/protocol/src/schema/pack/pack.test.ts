import { describe, expect, it } from "vitest";
import { LocalFileSchema, PackFileSchema } from "./pack.js";

// The example of docs/architecture/pack.md §1.
const DOC = {
  version: 1,
  revision: 3,
  pack: {
    id: "demo",
    name: "Demo pack",
    owner: "owner",
  },
  hub: {
    url: "https://hub.example",
  },
  devices: [
    {
      id: "phone-1",
      kind: "browser",
      label: "iPhone",
    },
  ],
  machines: {
    "hub-host": {
      roles: ["hub", "worker"],
      channel: "stable",
    },
    mac: {
      roles: ["worker", "console"],
      channel: "main",
    },
  },
  models: {
    providers: {
      anthropic: {
        keyRef: "anthropic",
      },
    },
    table: {
      main: "anthropic/claude-sonnet-5-5",
    },
  },
  keys: {
    anthropic: {
      machines: ["hub-host", "mac"],
    },
  },
  plugins: {
    "my-provider": {
      source: "plugins/my-provider",
    },
  },
  channels: {
    telegram: {
      enabled: false,
    },
    relay: {
      enabled: true,
    },
  },
  wolves: {
    alpha: {
      machine: "mac",
      persona: {
        identity: "wolves/alpha/AGENTS.md",
        color: "amber",
      },
      budget: {
        mode: "soft",
        perDay: 150,
      },
      roles: {
        acme: "contributor",
        personal: "librarian",
      },
      plugins: ["my-provider"],
      runtime: {
        tools: ["coding"],
        subagents: 3,
        memory: {
          consolidation: {
            trigger: "hybrid",
          },
        },
      },
    },
    ranger: {},
  },
};

const doc = () => structuredClone(DOC) as Record<string, any>;

describe("pack.yaml schema", () => {
  it("parses the design example; a wolf with no budget defaults to none", () => {
    const p = PackFileSchema.parse(doc());
    expect(p.revision).toBe(3);
    expect(p.wolves.alpha?.budget).toEqual({ mode: "soft", perDay: 150 });
    expect(p.wolves.ranger).toMatchObject({ budget: { mode: "none" }, status: "active", plugins: [] });
  });

  it("rejects a soft budget without perDay, an unknown machine and an unknown plugin", () => {
    const soft = doc();
    soft.wolves.alpha.budget = { mode: "hard" };
    expect(PackFileSchema.safeParse(soft).success).toBe(false);
    const machine = doc();
    machine.wolves.alpha.machine = "nowhere";
    expect(PackFileSchema.safeParse(machine).success).toBe(false);
    const plugin = doc();
    plugin.wolves.alpha.plugins = ["ghost"];
    expect(PackFileSchema.safeParse(plugin).success).toBe(false);
  });

  it("accepts an IANA timezone and rejects a made-up one", () => {
    const ok = doc();
    ok.timezone = "Europe/London";
    expect(PackFileSchema.parse(ok).timezone).toBe("Europe/London");
    const bad = doc();
    bad.timezone = "Mars/Olympus";
    expect(PackFileSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a misspelt key instead of ignoring it", () => {
    const d = doc();
    d.wolves.alpha.budjet = { mode: "hard", perDay: 5 };
    expect(PackFileSchema.safeParse(d).success).toBe(false);
    const top = doc();
    top.wolfs = {};
    expect(PackFileSchema.safeParse(top).success).toBe(false);
  });

  it("holds no secrets: a private key in signing and an apiKey under models are rejected; key references are fine", () => {
    const signing = doc();
    signing.signing = { alg: "ed25519", publicKey: "pub", privateKey: "x" };
    expect(PackFileSchema.safeParse(signing).success).toBe(false);
    const models = doc();
    models.models.providers.anthropic = { apiKey: "sk-example" };
    expect(PackFileSchema.safeParse(models).success).toBe(false);
    const ref = doc();
    ref.signing = { alg: "ed25519", publicKey: "pub" };
    expect(PackFileSchema.safeParse(ref).success).toBe(true);
  });

  it("secret names: authToken and privateKey fail; maxTokens and a tier with an extra key pass", () => {
    const withTier = (tier: Record<string, unknown>) => {
      const d = doc();
      d.wolves = { alpha: { tiers: { fast: tier } } };
      return PackFileSchema.safeParse(d).success;
    };
    expect(withTier({ model: "m", maxTokens: 2000 })).toBe(true);
    expect(withTier({ model: "m", temperature: 0.2 })).toBe(true);
    expect(withTier({ model: "m", authToken: "x" })).toBe(false);
    expect(withTier({ model: "m", privateKey: "x" })).toBe(false);
  });
});

describe("pack.yaml usage keys", () => {
  const prices = { version: "mine", models: { "anthropic/claude-sonnet-4-5": { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 } } };
  const withUsage = (extra: Record<string, unknown>, machine: Record<string, unknown> = {}) => ({
    ...DOC,
    ...extra,
    machines: { ...DOC.machines, "hub-host": { ...DOC.machines["hub-host"], ...machine } },
  });

  it("accepts pack-level usage.prices and machine usage.hubSummaries (absent means on)", () => {
    const p = PackFileSchema.parse(withUsage({ usage: { prices } }, { usage: { hubSummaries: false } }));
    expect(p.usage?.prices).toEqual(prices);
    expect(p.machines["hub-host"]!.usage).toEqual({ hubSummaries: false });
    expect(PackFileSchema.parse(withUsage({}, { usage: {} })).machines["hub-host"]!.usage).toEqual({ hubSummaries: true });
  });

  it("rejects a negative rate, a missing rate, an unknown usage key and a non-boolean switch", () => {
    const bad = (m: Record<string, unknown>) => ({ version: "v", models: { m } });
    expect(PackFileSchema.safeParse(withUsage({ usage: { prices: bad({ input: -1, output: 1, cacheRead: 0, cacheWrite: 0 }) } })).success).toBe(false);
    expect(PackFileSchema.safeParse(withUsage({ usage: { prices: bad({ input: 1, output: 1, cacheRead: 0 }) } })).success).toBe(false);
    expect(PackFileSchema.safeParse(withUsage({ usage: { prices, extra: 1 } })).success).toBe(false);
    expect(PackFileSchema.safeParse(withUsage({}, { usage: { hubSummaries: "no" } })).success).toBe(false);
  });
});

describe("local.yaml schema", () => {
  it("accepts cwd, ports and key references; rejects a non-numeric port", () => {
    const ok = { version: 1, machine: "mac", cwd: { alpha: "/work/a" }, ports: { alpha: 7421 }, keyRefs: { anthropic: "keychain:anthropic" } };
    expect(LocalFileSchema.parse(ok).cwd).toEqual({ alpha: "/work/a" });
    expect(LocalFileSchema.safeParse({ ...ok, ports: { alpha: "x" } }).success).toBe(false);
    expect(LocalFileSchema.safeParse({ ...ok, keyRefs: undefined, apiKey: "sk-example" }).success).toBe(false);
  });
});
