/** kb_read fallback: fetch one entry from the hub when the local mirror lacks it. */
const TIMEOUT_MS = 5000;
const MAX_CHARS = 20_000;

type Detail = { id?: string; title?: string; frontmatter?: Record<string, unknown>; body?: unknown };

/** Markdown of the entry from GET <hubUrl>/v1/kb/entries/<id>, or an error text. The token is only sent as a Bearer header and never appears in the result. */
export async function fetchKbEntryFromHub(
  hub: { url: string; token: string },
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl(`${hub.url.replace(/\/+$/, "")}/v1/kb/entries/${encodeURIComponent(id)}`, {
      headers: { authorization: `Bearer ${hub.token}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 404) return { ok: false, error: `the hub has no entry "${id}" (404)` };
    if (!res.ok) return { ok: false, error: `the hub answered HTTP ${res.status}` };
    const j = (await res.json()) as Detail & { body?: unknown };
    const d: Detail = typeof j.body === "object" && j.body !== null ? (j.body as Detail) : j;
    const body = typeof d.body === "string" ? d.body : undefined;
    if (body === undefined) return { ok: false, error: "the hub reply had no entry body" };
    const full = `(from the hub: not in the local KB mirror)\n# ${d.title ?? id}\n\n${body}`;
    return { ok: true, text: full.length > MAX_CHARS ? `${full.slice(0, MAX_CHARS)}\n\n[truncated at ${MAX_CHARS} characters]` : full };
  } catch (e) {
    // Never the error message: it can carry the hub URL or credentials.
    const err = e as { name?: string; code?: unknown; cause?: { code?: unknown } };
    const code = err.cause?.code ?? err.code;
    return {
      ok: false,
      error: `hub unreachable (${err.name === "TimeoutError" ? "timed out" : [err.name, typeof code === "string" ? code : ""].filter(Boolean).join(" ")})`,
    };
  }
}
