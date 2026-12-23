/**
 * Seam: ensureWorkAccess (electron/work-access.cjs), driven against a fake hubd on 127.0.0.1 and a temp wolf folder.
 * Catches: what lands in the wolf's .env, the default workspace and the wolf's role on it (with the pack ETag), re-minting a refused token.
 * Misses: that real hubd accepts the console token on /v1/work (the supervisor integration test needs apps/desktop/runtime built).
 */
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { ensureWorkAccess, renameLegacyWolfYamlKeys } = createRequire(import.meta.url)("./work-access.cjs");

let hub: Server;
let hubUrl: string;
let wolfDir: string;
let validTokens: Set<string>;
let domains: Set<string>;
let wolfRoles: Record<string, string> | null;
let packRev: number;
let minted: number;

beforeEach(async () => {
  validTokens = new Set(["good-token"]);
  domains = new Set(["personal"]);
  wolfRoles = { personal: "contributor" };
  packRev = 1;
  minted = 0;
  wolfDir = mkdtempSync(join(tmpdir(), "work-access-"));
  writeFileSync(join(wolfDir, "wolf.yaml"), "id: alice\nworkspaces: [personal]\nmemory:\n  live: true\n");
  hub = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const json = (s: number, o: unknown) => res.writeHead(s, { "content-type": "application/json" }).end(JSON.stringify(o));
      const u = new URL(req.url ?? "/", "http://x");
      if (u.pathname === "/v1/work")
        return validTokens.has(String(req.headers.authorization).replace(/^Bearer /, ""))
          ? json(200, { items: [] })
          : json(401, { code: "unauthenticated", message: "no" });
      if (req.headers.authorization !== "Bearer hub-token") return json(401, { error: "no" });
      // pack writes need the current pack ETag (428 without, 412 stale), as hubd
      const tag = () => `"e.${packRev}"`;
      const precondition = () =>
        req.headers["if-match"] === undefined
          ? (json(428, { error: { code: "precondition_required" } }), false)
          : req.headers["if-match"] !== tag()
            ? (json(412, { error: { code: "precondition_failed" } }), false)
            : true;
      const packed = (s: number, o: unknown) => res.writeHead(s, { "content-type": "application/json", etag: tag() }).end(JSON.stringify(o));
      const dm = /^\/v1\/workspaces\/(.+)$/.exec(u.pathname);
      if (dm) return domains.has(dm[1]) ? json(200, { id: dm[1] }) : json(404, { error: "nf" });
      if (u.pathname === "/v1/workspaces" && req.method === "POST") return (domains.add(JSON.parse(body).name), packRev++, json(201, {}));
      if (u.pathname === "/v1/pack") return packed(200, { revision: packRev, etag: tag(), pack: {} });
      if (u.pathname === "/v1/wolves" && req.method === "POST") {
        if (!precondition()) return;
        const b = JSON.parse(body);
        if (b.machine !== undefined) return json(400, { error: "the desktop does not name a machine" });
        return ((wolfRoles = b.roles), packRev++, packed(201, { wolf: b }));
      }
      if (u.pathname === "/v1/wolves/alice") {
        if (req.method === "PATCH") {
          if (!precondition()) return;
          return ((wolfRoles = { ...wolfRoles, ...JSON.parse(body).roles }), packRev++, packed(200, {}));
        }
        return wolfRoles ? packed(200, { wolf: { name: "alice", roles: wolfRoles } }) : json(404, { error: "nf" });
      }
      json(404, { error: "nf" });
    });
  });
  await new Promise<void>((r) => hub.listen(0, "127.0.0.1", r));
  hubUrl = `http://127.0.0.1:${(hub.address() as { port: number }).port}`;
});
afterEach(() => new Promise((r) => hub.close(r)));

const run = () =>
  ensureWorkAccess({
    wolfDir,
    wolfId: "alice",
    hubUrl,
    hubToken: "hub-token",
    mintToken: async () => (minted++, validTokens.add("fresh-token"), "fresh-token"),
  });

describe("work access for the app's wolf", () => {
  it("first launch: mints a token, writes WORK_* to a 0600 .env, creates the wolf-named domain and subscribes the wolf", async () => {
    await run();
    expect(readFileSync(join(wolfDir, ".env"), "utf8")).toBe(`WORK_ENDPOINT=${hubUrl}\nWORK_TOKEN=fresh-token\n`);
    expect(statSync(join(wolfDir, ".env")).mode & 0o777).toBe(0o600);
    expect(domains.has("alice")).toBe(true);
    expect(wolfRoles).toEqual({ personal: "contributor", alice: "contributor" });
    expect(readFileSync(join(wolfDir, "wolf.yaml"), "utf8")).toContain("workspaces: [personal, alice]");
  });

  it("upgrade: an existing .env without WORK_* gets them added and its other lines stay", async () => {
    writeFileSync(join(wolfDir, ".env"), "CLAUDE_CODE_OAUTH_TOKEN=abc\n# keep me\nFOO=bar\n", { mode: 0o644 });
    await run();
    expect(readFileSync(join(wolfDir, ".env"), "utf8")).toBe(
      `CLAUDE_CODE_OAUTH_TOKEN=abc\n# keep me\nFOO=bar\nWORK_ENDPOINT=${hubUrl}\nWORK_TOKEN=fresh-token\n`,
    );
    expect(statSync(join(wolfDir, ".env")).mode & 0o777).toBe(0o600);
  });

  it("is idempotent: a token hubd still accepts is reused, and a second run changes nothing", async () => {
    writeFileSync(join(wolfDir, ".env"), "WORK_TOKEN=good-token\n");
    await run();
    await run();
    expect(minted).toBe(0);
    expect(readFileSync(join(wolfDir, ".env"), "utf8")).toBe(`WORK_TOKEN=good-token\nWORK_ENDPOINT=${hubUrl}\n`);
    expect(wolfRoles).toEqual({ personal: "contributor", alice: "contributor" });
  });

  it("re-mints when hubd rejects the stored token, replacing it in place (a new port updates the endpoint too)", async () => {
    writeFileSync(join(wolfDir, ".env"), "WORK_ENDPOINT=http://127.0.0.1:1\nWORK_TOKEN=revoked\nFOO=bar\n");
    await run();
    expect(minted).toBe(1);
    expect(readFileSync(join(wolfDir, ".env"), "utf8")).toBe(`WORK_ENDPOINT=${hubUrl}\nWORK_TOKEN=fresh-token\nFOO=bar\n`);
  });

  it("upgrade: a wolf.yaml exactly as 0.4.0 setup wrote it has its legacy keys renamed once at start, then gets the domain, other lines kept", async () => {
    const file = join(wolfDir, "wolf.yaml");
    writeFileSync(
      file,
      `id: alice\nname: alice\ndomains: [personal, recipes]\nworkspace: /home/dev/Wolves/alice/workspace\nextensions: [memory]\nmemory:\n  live: true\n  defaultDomain: personal\n`,
    );
    expect(renameLegacyWolfYamlKeys(file)).toBe(true);
    expect(renameLegacyWolfYamlKeys(file)).toBe(false); // nothing left to rename: the file is not touched again
    await run();
    expect(readFileSync(file, "utf8")).toBe(
      `id: alice\nname: alice\nworkspaces: [personal, recipes, alice]\ncwd: /home/dev/Wolves/alice/workspace\nextensions: [memory]\nmemory:\n  live: true\n  defaultDomain: personal\n`,
    );
    expect(renameLegacyWolfYamlKeys(join(wolfDir, "missing.yaml"))).toBe(false);
  });

  it("a block-style workspaces list gets a new item; an unreadable shape is left alone", async () => {
    writeFileSync(join(wolfDir, "wolf.yaml"), "id: alice\nworkspaces:\n  - personal\n  - recipes\nmemory:\n  live: true\n");
    await run();
    expect(readFileSync(join(wolfDir, "wolf.yaml"), "utf8")).toBe("id: alice\nworkspaces:\n  - personal\n  - recipes\n  - alice\nmemory:\n  live: true\n");
    writeFileSync(join(wolfDir, "wolf.yaml"), "id: alice\nworkspaces: *shared\n");
    await run();
    expect(readFileSync(join(wolfDir, "wolf.yaml"), "utf8")).toBe("id: alice\nworkspaces: *shared\n");
  });

  it("registers the wolf with the default domain when the hub has no entry for it", async () => {
    wolfRoles = null;
    await run();
    expect(wolfRoles).toEqual({ personal: "contributor", alice: "contributor" });
  });
});
