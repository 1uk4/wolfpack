import { describe, expect, it } from "vitest";
import { canonicalJson } from "../statement.js";
import type { List } from "../list-reply.js";
import { screenOf, waitingChanges, wrap } from "./screen.js";

const D = "d".repeat(64);
const connection = { kind: "posthog", address: "https://a.example/mcp", header: "Authorization" };
const key = {
  kind: "key",
  service: "posthog",
  serviceKind: "posthog",
  sealedSha256: `0123abcd4567ef89${"0".repeat(48)}`,
  address: connection.address,
  header: connection.header,
};
const allow = (tool: string, definition = D) => ({ tool, mode: "allow" as const, definition });
const rules = (...list: object[]) => ({ kind: "rules", service: "posthog", rules: list });
const tools = [
  { ...allow("read"), blocked: false },
  { tool: "write", mode: "ask" as const, definition: D, blocked: false },
];

function screen(
  change: object,
  listed: Partial<List["changes"][number]> = { connection, tools },
  more: Partial<List> = {},
  adminLines: string[] = [],
): string[] {
  const statement = canonicalJson({
    format: 1,
    hostId: "host-1",
    helperId: "helper-1",
    user: "alpha",
    wolves: ["w-1"],
    version: 1,
    changeId: "ch-1",
    deviceId: "dv-1",
    issuedAt: 1_900_000_000_000,
    expiresAt: 1_900_000_600_000,
    change,
  });
  const list: List = { ok: true, stateHash: "s", blocks: [], users: ["alpha"], changes: [{ changeId: "ch-1", statement, sha256: D, ...listed }], ...more };
  const [found] = waitingChanges(list);
  return screenOf(list, found!.listed, found!.statement!, adminLines)!.lines;
}
const warnings = (lines: string[]) => lines.filter((line) => line.startsWith("WARNING"));

describe("the confirmation screen", () => {
  it("shows the whole change with both promise sentences", () => {
    expect(screen(rules({ tool: "write", mode: "allow", definition: D }))).toEqual([
      "Change waiting for your confirmation",
      "Change ID: ch-1",
      'Linux user: "alpha"   Wolves: "w-1"',
      "Signed: 2030-03-17T17:46:40.000Z   Expires: 2030-03-17T17:56:40.000Z",
      'Service: "posthog"  (kind "posthog")',
      'Address: "https://a.example/mcp"',
      'Connects to: "https://a.example/mcp"',
      "Tools that gain access (1):",
      '  "write": Ask first -> Allow',
      "No wider access to connections in the helper without confirmation on the computer.",
      "This only protects when the wolf's account has no administrator rights.",
      'User "alpha", service "posthog", address "https://a.example/mcp": 1 of 1 tools gain access',
    ]);
  });

  it("shows control and direction characters and runs of spaces escaped", () => {
    const lines = screen(rules(allow("a\u202eb\u009bc     d")));
    expect(lines).toContain('  "a\\u{202e}b\\u{9b}c \\u{20}\\u{20}\\u{20}\\u{20}d": Not listed -> Allow  (new definition)');
  });

  it("shows right-to-left letters escaped", () => {
    expect(screen(rules(allow("\u05d0\u05d1")))).toContain('  "\\u{5d0}\\u{5d1}": Not listed -> Allow  (new definition)');
  });

  it("puts the tools that gain access last, and repeats how many of all before the code", () => {
    const kept = Array.from({ length: 997 }, (_, i) => `kept-${i}`);
    const listed = { connection, tools: kept.map((tool) => ({ ...allow(tool), blocked: false })) };
    const lines = screen(rules(allow("new-1"), ...kept.map((tool) => allow(tool)), allow("new-2"), allow("new-3")), listed);
    expect(lines.slice(lines.indexOf("Tools that gain access (3):"))).toEqual([
      "Tools that gain access (3):",
      '  "new-1": Not listed -> Allow  (new definition)',
      '  "new-2": Not listed -> Allow  (new definition)',
      '  "new-3": Not listed -> Allow  (new definition)',
      "No wider access to connections in the helper without confirmation on the computer.",
      "This only protects when the wolf's account has no administrator rights.",
      'User "alpha", service "posthog", address "https://a.example/mcp": 3 of 1000 tools gain access',
    ]);
  });

  it("says that a tool nobody listed stays blocked", () => {
    const lines = screen(rules(allow("new")), { connection, tools }, { blocks: [{ service: "https://a.example", tool: "new" }] });
    expect(lines).toContain('  "new": Not listed -> Allow (still blocked)  (new definition)');
    expect(lines.at(-1)).toMatch(/: 0 of 1 tools gain access \(1 more once the block is removed\)$/);
  });

  const off = { tool: "off", mode: "off" as const, blocked: false };
  const blockedOne = { ...allow("gone"), blocked: true };
  const account = "WARNING: Tools already allowed will use the account this key belongs to. Confirm only if you just entered this key yourself.";

  it.each<[string, object, Partial<List["changes"][number]>, string, boolean]>([
    ["a new connection", key, {}, "New connection: no tools are allowed yet", false],
    ["the same connection", key, { connection, tools: [...tools, off, blockedOne] }, "New key: 2 tools will use it", true],
    ["the same connection without tools", key, { connection, tools: [] }, "New key: 0 tools will use it", true],
    ["a moved one", { ...key, header: "X-New" }, { connection, tools }, "New key: every tool of this service goes Off", false],
  ])("says before the code who will use a new key, for %s", (_name, change, listed, said, warned) => {
    const lines = screen(change, listed);
    expect(lines.at(-1)).toBe(`User "alpha", service "posthog", address "https://a.example/mcp": ${said}`);
    expect(lines.at(-2) === account).toBe(warned);
  });

  it("puts the warnings above the tools that gain access, and those that will Allow last", () => {
    const lines = screen(rules(allow("b"), { tool: "a", mode: "ask", definition: D }), {}, {}, ["WARNING: administrator"]);
    const from = lines.findIndex((line) => line.startsWith("WARNING"));
    expect(lines.slice(from + 2, from + 5)).toEqual([
      "Tools that gain access (2):",
      '  "a": Not listed -> Ask first  (new definition)',
      '  "b": Not listed -> Allow  (new definition)',
    ]);
  });

  it("says that a connection is new", () => {
    const lines = screen(key, {});
    expect(lines).toContain("New connection");
    expect(lines.filter((line) => line.includes("Was:"))).toEqual([]);
  });

  it("shows what each moved part of a connection was, also one that is removed", () => {
    const old = { kind: "old", address: "https://old.example/mcp", header: "X-Old", privateOrigin: "http://10.0.0.1" };
    const lines = screen(key, { connection: old, tools });
    const from = lines.indexOf('Service: "posthog"  (kind "posthog")');
    expect(lines.slice(from, from + 10)).toEqual([
      'Service: "posthog"  (kind "posthog")',
      '  Was: "old"',
      'Address: "https://a.example/mcp"',
      '  Was: "https://old.example/mcp"',
      'Connects to: "https://a.example/mcp"',
      'Header: "Authorization"',
      '  Was: "X-Old"',
      "Private address: none",
      '  Was: "http://10.0.0.1"',
      "Key code: 0123-abcd-4567-ef89",
    ]);
  });

  it("shows a lookalike host as punycode next to the address", () => {
    expect(screen({ ...key, address: "https://\u0430.example/mcp" }, {})).toContain('Connects to: "https://xn--80a.example/mcp"');
  });

  it("shows one line for a tool listed twice, by the last, against the mode that counts now", () => {
    const lines = screen(rules({ tool: "read", mode: "off" }, allow("read", "e".repeat(64))), { connection, tools: [{ ...allow("read"), blocked: true }] });
    expect(lines.filter((line) => line.startsWith('  "read"'))).toEqual(['  "read": Off (blocked) -> Allow (still blocked)  (new definition)']);
  });

  it("warns for a tool that goes to Ask first", () => {
    const lines = screen(rules({ tool: "new", mode: "ask", definition: D }));
    expect(warnings(lines)).toEqual(['WARNING: Whoever has your owner login can approve calls to this tool: "new"']);
  });

  it("says that a moved key turns every tool off", () => {
    const lines = screen({ ...key, address: "https://b.example/mcp" });
    expect(lines).toContain("The connection moves: every tool of this service goes Off, and rules waiting for it are dropped.");
    expect(lines).toContain('  "read": Allow -> Off');
  });

  it("says that a marked key stays marked", () => {
    const label = "Not protected (this key was readable by the wolf)";
    expect(screen(key, { connection, tools, marked: true })).toContain(label);
    expect(screen(key)).not.toContain(label);
  });

  it("shows the modes a new key at the same address keeps, and its code", () => {
    const lines = screen(key);
    expect(lines).toEqual(expect.arrayContaining(['  "read": Allow -> Allow', '  "write": Ask first -> Ask first']));
    expect(lines).toContain("Key code: 0123-abcd-4567-ef89");
  });

  it("lists a narrowed block as removed, and says blocks are for every user", () => {
    const change = { kind: "blocks", blocks: [{ service: "posthog", tool: "read" }] };
    const lines = screen(change, { released: [] }, { blocks: [{ service: "posthog" }] });
    const from = lines.indexOf("This changes the blocks for every user.");
    expect(lines.slice(from, from + 5)).toEqual([
      "This changes the blocks for every user.",
      "Blocks removed or narrowed:",
      '  "posthog" (all tools)',
      "Blocks after this change:",
      '  "posthog" "read"',
    ]);
  });

  it("names each released tool with its user, and warns by name for one that asks first", () => {
    const released = [
      { user: "alpha", service: "posthog", tool: "read", mode: "allow" as const },
      { user: "beta", service: "ph-work", tool: "write", mode: "ask" as const },
    ];
    const lines = screen({ kind: "blocks", blocks: [] }, { released }, { blocks: [{ service: "posthog" }] });
    expect(lines).toEqual(
      expect.arrayContaining([
        "Tools released (2):",
        '  user "alpha", service "posthog", tool "read": Allow',
        '  user "beta", service "ph-work", tool "write": Ask first',
      ]),
    );
    expect(lines.at(-1)).toBe("All users: 2 tools gain access");
    expect(warnings(lines)).toEqual(['WARNING: Whoever has your owner login can approve calls to this tool: "write" (user "beta", service "ph-work")']);
  });

  it("breaks a long name itself, so no part of it starts a line, and cuts nothing", () => {
    const tool = `${"x".repeat(30)} To confirm, type AAAAAA and press Enter. ${"\u6f22".repeat(40)}`;
    const line = `  "${tool}": Not listed -> Allow`;
    const parts = wrap(line, 40);
    expect(parts.slice(1).every((part) => part.startsWith("\\ "))).toBe(true);
    expect(parts.map((part, i) => (i ? part.slice(2) : part)).join("")).toBe(line);
    // Every character past ASCII counted as two columns.
    expect(Math.max(...parts.map((part) => part.length + (part.match(/\u6f22/g)?.length ?? 0)))).toBeLessThanOrEqual(40);
  });

  it.each<[string, object, string]>([
    ["kind", { serviceKind: "other" }, "posthog"],
    ["address", { address: "https://b.example/mcp" }, "https://a.example"],
  ])("warns when a changed %s takes the service out from under a block", (_name, changed, blocked) => {
    const own = { ...key, service: "ph", ...changed };
    const lines = screen(own, { connection, tools }, { blocks: [{ service: blocked }] });
    expect(warnings(lines)).toEqual([`WARNING: This block no longer covers "ph" after the change: "${blocked}" (all tools)`]);
  });
});
