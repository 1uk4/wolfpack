import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let counter = 0;
vi.mock("node:crypto", async (orig) => {
  const actual = await orig<typeof import("node:crypto")>();
  // Deterministic randomness: the Nth call returns n bytes all equal to N.
  return { ...actual, randomBytes: (n: number) => Buffer.alloc(n, ++counter) };
});

import { createHash } from "node:crypto";
import { createTokenStore } from "./auth.js";
import { loadOrCreateSigningKey, signingKeyFile } from "../../adapters/signing-key.js";

const T0 = Date.parse("2026-01-02T03:04:05.000Z");
const sha = (v: string) => createHash("sha256").update(v).digest("hex");
let dir = "";
const authDir = () => join(dir, "auth");
const mode = (p: string) => statSync(p).mode & 0o777;
const raw = (name: string) => readFileSync(join(authDir(), name), "utf8");
const files = () => readdirSync(authDir()).sort();

beforeEach(() => {
  counter = 0;
  dir = mkdtempSync(join(tmpdir(), "auth-disk-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const PAIR_HASH = "3f9d557984c872cd5bdc9f0db2989f67a85cf0770d6565334d7089e706ba778a"; // sha256("AQEBAQEBAQEBAQEB"), 12 x 0x01 as base64url
const TOK_HASH = "4f6a3bb5a6c72d17856be15f62e747ef88df8139f0c38411c8501164c1c1bdd8"; // sha256 of 32 x 0x04 as base64url
const TOKEN = "BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ";
const MINTED = `{
  "tokens": [],
  "pairings": [
    {
      "hash": "${PAIR_HASH}",
      "kind": "console",
      "label": "Lap",
      "createdAt": "2026-01-02T03:04:05.000Z",
      "expiresAt": "2026-01-02T03:14:05.000Z"
    }
  ]
}
`;
const REDEEMED = `{
  "tokens": [
    {
      "id": "tok-0505050505",
      "hash": "${TOK_HASH}",
      "label": "Lap",
      "kind": "console",
      "owner": "owner",
      "createdAt": "2026-01-02T03:04:05.000Z"
    }
  ],
  "pairings": []
}
`;
const paired = () => {
  const s = createTokenStore(dir, () => T0);
  const { code } = s.mintPairingCode({ kind: "console", label: "Lap" });
  s.redeem(code, "x");
  return s;
};

describe("tokens.json and last-used.json", () => {
  it("a minted pairing code is written as exact bytes, mode 0600, with only a hash and no tmp or lock left", () => {
    const { code } = createTokenStore(dir, () => T0).mintPairingCode({ kind: "console", label: "Lap" });
    expect(code).toBe("AQEBAQEBAQEBAQEB");
    expect(raw("tokens.json")).toBe(MINTED);
    expect(raw("tokens.json")).not.toContain(code);
    expect(mode(join(authDir(), "tokens.json"))).toBe(0o600);
    expect(files()).toEqual(["tokens.json"]);
  });

  it("a scope-bound code stores signed, scope and the machine host as exact bytes", () => {
    createTokenStore(dir, () => T0).mintPairingCode({ scope: "machine:box-1", mintedBy: "tok-x" });
    expect(raw("tokens.json")).toBe(`{
  "tokens": [],
  "pairings": [
    {
      "hash": "${PAIR_HASH}",
      "kind": "worker",
      "hostId": "box-1",
      "mintedBy": "tok-x",
      "signed": true,
      "scope": "machine:box-1",
      "createdAt": "2026-01-02T03:04:05.000Z",
      "expiresAt": "2026-01-02T03:14:05.000Z"
    }
  ]
}
`);
  });

  it("redeeming rewrites tokens.json with the token hash only, never the plaintext token or code", () => {
    const s = createTokenStore(dir, () => T0);
    const { code } = s.mintPairingCode({ kind: "console", label: "Lap" });
    const r = s.redeem(code, "x");
    expect(r.token).toBe(TOKEN);
    expect(raw("tokens.json")).toBe(REDEEMED);
    expect(raw("tokens.json")).not.toContain(TOKEN);
    expect(raw("tokens.json")).not.toContain(code);
    expect(mode(join(authDir(), "tokens.json"))).toBe(0o600);
    expect(files()).toEqual(["tokens.json"]);
  });

  it("last-used.json is compact JSON plus newline, mode 0600, and flush drops ids that are no longer tokens", () => {
    const s = paired();
    writeFileSync(join(authDir(), "last-used.json"), JSON.stringify({ "tok-gone": "2025-01-01T00:00:00.000Z" }));
    s.touch("tok-0505050505");
    s.flush();
    expect(raw("last-used.json")).toBe('{"tok-0505050505":"2026-01-02T03:04:05.000Z"}\n');
    expect(mode(join(authDir(), "last-used.json"))).toBe(0o600);
    expect(files()).toEqual(["last-used.json", "tokens.json"]);
  });

  it("a rewrite tightens a wider tokens.json and last-used.json back to 0600", () => {
    const s = paired();
    s.touch("tok-0505050505");
    s.flush();
    for (const n of ["tokens.json", "last-used.json"]) chmodSync(join(authDir(), n), 0o644);
    s.setOwner("tok-0505050505", true);
    s.touch("tok-0505050505");
    s.flush();
    expect(mode(join(authDir(), "tokens.json"))).toBe(0o600);
    expect(mode(join(authDir(), "last-used.json"))).toBe(0o600);
  });

  it("a revoke that removes the last token leaves an empty store in the same format", () => {
    const s = paired();
    expect(s.revoke("tok-0505050505")).toBe(true);
    expect(raw("tokens.json")).toBe('{\n  "tokens": [],\n  "pairings": []\n}\n');
  });

  it("a read-only operation never creates the auth dir or any file", () => {
    const s = createTokenStore(dir, () => T0);
    expect(s.list()).toEqual([]);
    expect(s.verify("nope")).toBeUndefined();
    expect(s.revokeWhere(() => true)).toEqual([]);
    expect(existsSync(authDir())).toBe(false);
  });

  it("a failed rename of last-used.json leaves its tmp file behind, named <file>.<pid>.<8 hex>.tmp", () => {
    const s = paired();
    mkdirSync(join(authDir(), "last-used.json"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    s.touch("tok-0505050505");
    s.flush();
    expect(err).toHaveBeenCalled();
    const tmps = files().filter((f) => f.endsWith(".tmp"));
    expect(tmps).toHaveLength(1);
    expect(tmps[0]).toMatch(new RegExp(`^last-used\\.json\\.${process.pid}\\.[0-9a-f]{8}\\.tmp$`));
    expect(mode(join(authDir(), tmps[0]!))).toBe(0o600);
  });
});

describe("the lock file", () => {
  it("is created exclusively with mode 0600 holding the nonce, and removed afterwards", () => {
    const s = createTokenStore(dir, () => T0);
    const lock = join(authDir(), "tokens.json.lock");
    s.withLockForTest(() => {
      expect(readFileSync(lock, "utf8")).toBe("010101010101010101010101");
      expect(mode(lock)).toBe(0o600);
    });
    expect(existsSync(lock)).toBe(false);
  });

  it("a stale lock is broken and nothing (lock or moved-aside copy) is left", () => {
    mkdirSync(authDir(), { recursive: true });
    const lock = join(authDir(), "tokens.json.lock");
    writeFileSync(lock, "dead-holder");
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    createTokenStore(dir, () => T0).mintPairingCode({ kind: "console", label: "Lap" });
    expect(files()).toEqual(["tokens.json"]);
  });

  it("a live lock held by another process makes a writer fail with busy and leaves it in place", () => {
    mkdirSync(authDir(), { recursive: true });
    const lock = join(authDir(), "tokens.json.lock");
    writeFileSync(lock, "other");
    const s = createTokenStore(dir, () => T0, { waitMs: 0 });
    expect(() => s.mintPairingCode({ kind: "console" })).toThrow(/locked/);
    expect(readFileSync(lock, "utf8")).toBe("other");
  });
});

describe("loading existing files", () => {
  const legacy = `{"tokens":[{"id":"tok-old","hash":"${sha("legacy-secret")}","label":"old","kind":"worker","hostId":"box-1","owner":"owner","createdAt":"2025-01-01T00:00:00.000Z","futureField":7}],"pairings":"junk"}`;

  it("a hand-written legacy file (no scope, no trailing newline, odd pairings) loads and still verifies", () => {
    mkdirSync(authDir(), { recursive: true });
    writeFileSync(join(authDir(), "tokens.json"), legacy);
    const s = createTokenStore(dir, () => T0);
    expect(s.verify("legacy-secret")?.id).toBe("tok-old");
    expect(s.verify("other")).toBeUndefined();
    expect(s.list()).toEqual([{ id: "tok-old", label: "old", kind: "worker", hostId: "box-1", owner: "owner", createdAt: "2025-01-01T00:00:00.000Z", futureField: 7, lastUsedAt: null }]);
  });

  it("a write on a legacy file normalises the format and keeps unknown fields", () => {
    mkdirSync(authDir(), { recursive: true });
    writeFileSync(join(authDir(), "tokens.json"), legacy);
    createTokenStore(dir, () => T0).mintPairingCode({ kind: "console", label: "Lap" });
    const j = JSON.parse(raw("tokens.json"));
    expect(j.tokens[0].futureField).toBe(7);
    expect(j.pairings).toHaveLength(1);
    expect(raw("tokens.json")).toBe(JSON.stringify(j, null, 2) + "\n");
  });

  it("a corrupt tokens.json refuses every token, makes writers throw and is never overwritten", () => {
    mkdirSync(authDir(), { recursive: true });
    writeFileSync(join(authDir(), "tokens.json"), "{not json");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = createTokenStore(dir, () => T0);
    expect(s.verify("anything")).toBeUndefined();
    expect(s.ids()).toEqual([]);
    expect(err).toHaveBeenCalledTimes(1);
    expect(() => s.mintPairingCode({ kind: "console" })).toThrow(SyntaxError);
    expect(() => s.list()).toThrow(SyntaxError);
    expect(raw("tokens.json")).toBe("{not json");
    expect(files()).toEqual(["tokens.json"]);
  });

  it("a corrupt last-used.json reads as empty and is replaced on the next flush", () => {
    const s = paired();
    writeFileSync(join(authDir(), "last-used.json"), "garbage");
    expect(s.list()[0]!.lastUsedAt).toBeNull();
    s.touch("tok-0505050505");
    s.flush();
    expect(raw("last-used.json")).toBe('{"tok-0505050505":"2026-01-02T03:04:05.000Z"}\n');
  });

  it("flush does not touch last-used.json while tokens.json is unreadable", () => {
    const s = paired();
    writeFileSync(join(authDir(), "last-used.json"), '{"keep":"me"}\n');
    writeFileSync(join(authDir(), "tokens.json"), "{bad");
    vi.spyOn(console, "error").mockImplementation(() => {});
    s.touch("tok-0505050505");
    s.flush();
    expect(raw("last-used.json")).toBe('{"keep":"me"}\n');
  });
});

describe("signing-key.json", () => {
  it("is created as pretty JSON plus newline with exactly kid, privateKeyPem, publicKeyPem; file 0600, dir 0700, no tmp left", () => {
    const k = loadOrCreateSigningKey(dir);
    const text = readFileSync(signingKeyFile(dir), "utf8");
    expect(text).toBe(JSON.stringify({ kid: k.kid, privateKeyPem: k.privateKeyPem, publicKeyPem: k.publicKeyPem }, null, 2) + "\n");
    expect(Object.keys(JSON.parse(text))).toEqual(["kid", "privateKeyPem", "publicKeyPem"]);
    expect(k.privateKeyPem).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
    expect(mode(signingKeyFile(dir))).toBe(0o600);
    expect(mode(authDir())).toBe(0o700);
    expect(files()).toEqual(["signing-key.json"]);
    expect(loadOrCreateSigningKey(dir)).toEqual(k);
    expect(readFileSync(signingKeyFile(dir), "utf8")).toBe(text);
  });

  it("an existing key with wider permissions is warned about but not chmodded", () => {
    loadOrCreateSigningKey(dir);
    chmodSync(signingKeyFile(dir), 0o644);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    loadOrCreateSigningKey(dir);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("readable by group/other"));
    expect(mode(signingKeyFile(dir))).toBe(0o644);
  });

  it("a file that is not a valid key makes creation fail and is left untouched", () => {
    mkdirSync(authDir(), { recursive: true });
    writeFileSync(signingKeyFile(dir), "{}");
    expect(() => loadOrCreateSigningKey(dir)).toThrow(/not a valid signing key/);
    expect(readFileSync(signingKeyFile(dir), "utf8")).toBe("{}");
    expect(files()).toEqual(["signing-key.json"]);
  });
});
