export interface HubTarget {
  baseUrl: string;
  /** Per-device bearer token (worker token of this wolf's host). */
  token?: string;
  /** Injectable for tests. */
  fetch?: typeof fetch;
}

/**
 * The hub configured in `env` (WOLFPACK_HUB_URL / WOLFPACK_HUB_TOKEN), or undefined. With `work` (the wolf's WORK_ENDPOINT / WORK_TOKEN) and no
 * WOLFPACK_HUB_URL, falls back to the Work endpoint, which is the hub's base URL, with the Work token.
 */
export function hubTargetFromEnv(
  env: Record<string, string | undefined> = process.env,
  work?: { endpoint?: string; token?: string },
): HubTarget | undefined {
  const baseUrl = env.WOLFPACK_HUB_URL?.trim();
  if (baseUrl) return { baseUrl, token: env.WOLFPACK_HUB_TOKEN?.trim() || undefined };
  const ep = (work?.endpoint ?? "").trim().replace(/\/+$/, "");
  if (ep && work?.token) return { baseUrl: ep, token: work.token };
  return undefined;
}
