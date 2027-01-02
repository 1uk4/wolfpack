import { describe, expect, it } from "vitest";
import type { State } from "./state.js";
import type { Statement } from "./statement.js";
import { widens } from "./widen.js";

type Change = Statement["change"];
type Rules = Extract<Change, { kind: "rules" }>["rules"];

const hash = "sha256:aaaaaaaaaaaa";
const other = "sha256:bbbbbbbbbbbb";
const off = (tool: string) => ({ tool, mode: "off" as const });
const ask = (tool: string, definition = hash) => ({ tool, mode: "ask" as const, definition });
const allow = (tool: string, definition = hash) => ({ tool, mode: "allow" as const, definition });

const services: State["users"][number]["services"] = [
  {
    service: "posthog",
    connection: { kind: "posthog", key: "k", address: "https://a.example/mcp", header: "Authorization" },
    rules: [off("closed"), ask("asked"), allow("open")],
  },
];
const blocks = [{ service: "posthog", tool: "drop" }, { service: "mail" }];
const rules = (...list: Rules): Change => ({ kind: "rules", service: "posthog", rules: list });
const blocked = (...list: State["blocks"]): Change => ({ kind: "blocks", blocks: list });

describe("widens", () => {
  it.each<[string, Change]>([
    [
      "a new key",
      { kind: "key", service: "posthog", serviceKind: "posthog", sealedSha256: "0".repeat(64), address: "https://a.example/mcp", header: "Authorization" },
    ],
    ["Off to Ask first", rules(ask("closed"))],
    ["Ask first to Allow", rules(allow("asked"))],
    ["a tool not listed before", rules(ask("new"))],
    ["another definition at the same mode", rules(allow("open", other))],
    ["another definition at a lower mode", rules(ask("open", other))],
    ["a duplicate tool ending in Allow", rules(off("asked"), allow("asked"))],
    ["rules for a service that is not connected", { kind: "rules", service: "other", rules: [ask("asked")] }],
    ["a removed block", blocked({ service: "mail" })],
    ["a block narrowed to one tool", blocked({ service: "posthog", tool: "drop" }, { service: "mail", tool: "send" })],
    ["a block moved to another service", blocked({ service: "posthog", tool: "drop" }, { service: "chat" })],
    ["a change of an unknown kind", { kind: "wipe" } as never],
    ["a rule of an unknown mode", rules({ tool: "asked", mode: "always", definition: hash } as never)],
  ])("needs confirming for %s", (_name, change) => {
    expect(widens(services, blocks, change)).toBe(true);
  });

  it.each<[string, Change]>([
    ["Allow to Ask first", rules(ask("open"))],
    ["the same rules", rules(off("closed"), ask("asked"), allow("open"))],
    ["a tool turned off", rules(off("open"), off("new"))],
    ["a duplicate tool ending in Off", rules(allow("closed", other), off("closed"))],
    ["a block widened to its whole service", blocked({ service: "posthog" }, { service: "mail" })],
    ["an added block", blocked(...blocks, { service: "chat" })],
    ["a disconnect", { kind: "disconnect", service: "posthog" }],
    ["an approval, which is refused elsewhere", { kind: "approval", digest: "0".repeat(64) }],
  ])("needs no confirming for %s", (_name, change) => {
    expect(widens(services, blocks, change)).toBe(false);
  });
});
