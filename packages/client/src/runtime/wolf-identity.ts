/** The wolf's hub credential and work identity, read from env and credential files. Pure: no wolfd state. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The token in use and where it came from: `perWolf` is true only for the wolf's own credential (its actor comes from the token). */
export interface WolfTokenSource {
  token: string;
  perWolf: boolean;
}

function readTrimmed(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim() || undefined;
  } catch {
    return undefined; // no such credential
  }
}

/**
 * The wolf's Bearer token (decisions/0004, 0043). Never from wolf.yaml or argv. First hit wins:
 *   1. WORK_ENDPOINT and WORK_TOKEN both set: the explicit pair (a sandboxed wolf's local Work server must not get the host's
 *      credential). Shared token: `perWolf` false.
 *   2. The per-wolf credential `$CREDENTIALS_DIRECTORY/wolfpack-token`, or the file named by WOLFPACK_TOKEN_FILE (the CLI's
 *      lookup order in packages/cli tokens.ts; the harness does not depend on the CLI, so the two reads are repeated here). `perWolf` true.
 *   3. WORK_TOKEN alone: shared, `perWolf` false.
 * Undefined when none is set.
 */
export function wolfToken(env: Record<string, string | undefined> = process.env): WolfTokenSource | undefined {
  const shared = env.WORK_TOKEN?.trim() || undefined;
  if (shared && env.WORK_ENDPOINT?.trim()) return { token: shared, perWolf: false };
  const own =
    (env.CREDENTIALS_DIRECTORY ? readTrimmed(join(env.CREDENTIALS_DIRECTORY, "wolfpack-token")) : undefined) ??
    (env.WOLFPACK_TOKEN_FILE ? readTrimmed(env.WOLFPACK_TOKEN_FILE) : undefined);
  if (own) return { token: own, perWolf: true };
  return shared ? { token: shared, perWolf: false } : undefined;
}

/**
 * The hub target for a wolf's work writers: endpoint, token, and the `X-Wolf` value to send. A per-wolf token names the actor,
 * so `wolf` is null (no header); on the shared WORK_TOKEN it is the wolf's name (decision 0043). Writers take `wolf: null` as "send none".
 */
export function wolfWorkIdentity(
  env: Record<string, string | undefined>,
  wolfName: string | undefined,
): { endpoint: string; token: string; wolf: string | null | undefined } {
  const t = wolfToken(env);
  return { endpoint: env.WORK_ENDPOINT ?? "", token: t?.token ?? "", wolf: t?.perWolf ? null : wolfName };
}
