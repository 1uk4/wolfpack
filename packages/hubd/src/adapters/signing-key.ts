/**
 * The hub's token-signing keypair (work-wolfpack-ZDgJeBQ), generated once and kept at `<dataDir>/auth/signing-key.json` (0600, in a 0700 dir).
 *
 * TODO(F5): docs/design/restructure/03-pack.md §2 and 06-contract.md put the token-signing key in `pack.yaml`. hubd cannot read
 * pack.yaml yet, so the key lives under the hub data dir until F5 moves it; `loadOrCreateSigningKey` is the one place to change.
 *
 * Export: the key is deliberately NOT part of `hubd export` / `import`. `auth/` is not exported (opaque tokens are not either), so a
 * moved hub re-pairs its devices anyway and mints a fresh key then; signed tokens of the old hub stop verifying, which is the point.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, linkSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { generateHubKeyPair, type HubKeyPair } from "../services/auth/signed-token.js";

export function signingKeyFile(dataDir: string): string {
  return join(dataDir, "auth", "signing-key.json");
}

const read = (file: string): HubKeyPair | undefined => {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as Partial<HubKeyPair>;
    return j.kid && j.privateKeyPem && j.publicKeyPem ? { kid: j.kid, privateKeyPem: j.privateKeyPem, publicKeyPem: j.publicKeyPem } : undefined;
  } catch {
    return undefined;
  }
};

/** Read the key if it exists and is valid; NEVER creates it (the verify path must not). Warns once per call when the file is group/world accessible. */
export function readSigningKey(dataDir: string): HubKeyPair | undefined {
  const file = signingKeyFile(dataDir);
  const k = read(file);
  if (k) {
    try {
      if (statSync(file).mode & 0o077) console.error(`hubd: ${file} is readable by group/other; run chmod 600 on it`);
    } catch {
      /* gone meanwhile */
    }
  }
  return k;
}

/** Read the key, creating it on first use. Creation is race-safe across processes: a temp file is hard-linked into place, so the first writer wins and the rest read it. Throws when a file exists but is not a valid key. */
export function loadOrCreateSigningKey(dataDir: string): HubKeyPair {
  const file = signingKeyFile(dataDir);
  const existing = readSigningKey(dataDir);
  if (existing) return existing;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const key = generateHubKeyPair();
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, JSON.stringify(key, null, 2) + "\n", { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
    linkSync(tmp, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  } finally {
    unlinkSync(tmp);
  }
  const won = read(file);
  if (!won) throw new Error(`${file} exists but is not a valid signing key`);
  return won;
}

/** What a machine caches: the public half only. */
export const publicHalf = (k: HubKeyPair): { kid: string; publicKeyPem: string } => ({ kid: k.kid, publicKeyPem: k.publicKeyPem });
