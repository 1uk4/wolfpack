/** Test helpers: mint device tokens the way `hubd pair` does (straight into the token store) and add wolves on machines. No production mint route. */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createTokenStore, OWNER, type TokenRecord } from "../services/auth/auth.js";
import { tokensFile } from "../ports/layout.js";
import type { HubServer } from "../server.js";
import { packSeeder } from "./pack-seed.js";

/** Mint a console (operator) token in `dataDir`. */
export function mintOperatorToken(dataDir: string): string {
  const s = createTokenStore(dataDir);
  const r = s.redeem(s.mintPairingCode({ kind: "console" }).code, "test-operator", "console");
  s.setOwner(r.tokenId, true); // the operator in tests is the owner device
  return r.token;
}

/** Mint a worker token bound to `hostId` in `dataDir`. */
export function mintWorkerToken(dataDir: string, hostId: string): string {
  const s = createTokenStore(dataDir);
  return s.redeem(s.mintPairingCode({ kind: "worker", hostId }).code, `test-${hostId}`, "worker", hostId).token;
}

/** Mint a machine-scoped worker token (scope `machine:<hostId>`), as a re-paired host gets. Plain mintWorkerToken stays scope-less (legacy). */
export function mintScopedWorkerToken(dataDir: string, hostId: string): string {
  const s = createTokenStore(dataDir);
  return s.redeem(s.mintPairingCode({ kind: "worker", hostId, scope: `machine:${hostId}` }).code, `test-${hostId}`, "worker", hostId).token;
}

export const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

/**
 * Add `wolf` on machine `hostId` (the machine added if needed) through the v1 pack routes with `operator`'s token. A worker token of that
 * machine may then act for the wolf. `extra.domains` are its subscriptions (contributor roles). Returns that worker token's headers.
 */
export async function registerWolfOnHost(
  hub: Pick<HubServer, "url" | "dataDir">,
  operator: Record<string, string>,
  wolf: string,
  hostId: string,
  extra: Record<string, unknown> = {},
): Promise<Record<string, string>> {
  const seed = packSeeder(hub.url, operator);
  await seed.must(seed.machine(hostId), `adding machine ${hostId}`, true);
  // A wolf with no workspace may not contribute (no role is no access), so a test wolf defaults to the "wolfpack" workspace the contribution tests use.
  if (extra.domains === undefined) await seed.must(seed.workspace("wolfpack"), "adding workspace wolfpack", true);
  await seed.must(seed.wolf(wolf, { host: hostId, ...(extra.domains === undefined ? { domains: ["wolfpack"] } : {}), ...extra }), `adding wolf ${wolf}`, true);
  return bearer(mintWorkerToken(hub.dataDir, hostId));
}

/** Headers for the standard test cast: operator + wolves w1 (host h1) and w2 (host h2). */
export async function standardCast(
  hub: Pick<HubServer, "url" | "dataDir">,
  domain?: string,
): Promise<{ operator: Record<string, string>; wolf: Record<string, string>; wolf2: Record<string, string> }> {
  const operator = bearer(mintOperatorToken(hub.dataDir));
  // The pack's workspaces are the declared domains, so a test's domain is a workspace here to be declared.
  if (domain) await packSeeder(hub.url, operator).workspace(domain);
  const wolf = await registerWolfOnHost(hub, operator, "w1", "h1");
  const wolf2 = await registerWolfOnHost(hub, operator, "w2", "h2");
  return { operator, wolf, wolf2 };
}

/** Operator headers plus one worker-token header set per wolf; each wolf is added on its own machine `h-<wolf>`. */
export async function wolfCast(
  hub: Pick<HubServer, "url" | "dataDir">,
  wolves: string[],
  domain?: string,
): Promise<{ operator: Record<string, string>; wolves: Record<string, Record<string, string>> }> {
  const operator = bearer(mintOperatorToken(hub.dataDir));
  if (domain) await packSeeder(hub.url, operator).workspace(domain);
  const out: Record<string, Record<string, string>> = {};
  for (const w of wolves) out[w] = await registerWolfOnHost(hub, operator, w, `h-${w}`);
  return { operator, wolves: out };
}

/** Fixed test secrets, so module-level constants can be used across several data dirs (see `seedTokens`). */
export const OP_TOKEN = "test-operator-token";
export const workerTokenFor = (hostId: string): string => `test-worker-token-${hostId}`;
export const OP = bearer(OP_TOKEN);
export const workerHeaders = (hostId: string): Record<string, string> => bearer(workerTokenFor(hostId));

/**
 * Write a token store into `dataDir` holding the fixed operator token (OP_TOKEN) and one worker token per host id (workerTokenFor).
 * Test only: it writes the same file `hubd pair` writes, with known secrets. Call it before (or after) createHubServer on that dir.
 */
export function seedTokens(dataDir: string, hostIds: string[] = []): void {
  const sha = (v: string) => createHash("sha256").update(v).digest("hex");
  const at = new Date().toISOString();
  const tokens: TokenRecord[] = [
    { id: "tok-test-operator", hash: sha(OP_TOKEN), label: "test-operator", kind: "console", owner: OWNER, isOwner: true, createdAt: at },
    ...hostIds.map((h): TokenRecord => ({
      id: `tok-test-${h}`,
      hash: sha(workerTokenFor(h)),
      label: `test-${h}`,
      kind: "worker",
      hostId: h,
      owner: OWNER,
      createdAt: at,
    })),
  ];
  const file = tokensFile(dataDir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ tokens, pairings: [] }, null, 2) + "\n", { mode: 0o600 });
}
