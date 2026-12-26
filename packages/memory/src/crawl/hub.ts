/**
 * The hub target and the hub reads that are not contributions (the domain registry), plus the value-free helpers a crawl shares.
 *
 * Config (same knobs as the console): `WOLFPACK_HUB_URL` (the hubd base URL) and `WOLFPACK_HUB_TOKEN` (a per-device bearer token from `hubd pair`).
 * Releasing a crawl no longer talks to the hub from here: every contribution is filed through `KbPort.submit` (`emit.ts`) into the wolf's
 * inbox lane and delivered by the machine outbox; receipts and the hash check are read through the port too (decision 0084).
 */
import { createHash } from "node:crypto";
import { redactUrl } from "@wolfpack/kb-core/redact";
import type { HubTarget } from "@wolfpack/client/glue";

/** A short, value-free reference to a den topic id (first 8 hex of its sha256), the same one the hub puts in its refusal. */
export function entryRef(denTopicId: string): string {
  return createHash("sha256").update(denTopicId).digest("hex").slice(0, 8);
}

/** The workspaces (KB domains) declared on the hub (GET /v1/workspaces, paged), or null when the hub cannot be read. */
export async function listDomainsOnHub(hub: HubTarget): Promise<Set<string> | null> {
  try {
    const names = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const q: string = `limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res: Response = await (hub.fetch ?? fetch)(`${redactUrl(hub.baseUrl)}/v1/workspaces?${q}`, {
        headers: hub.token ? { Authorization: `Bearer ${hub.token}` } : {},
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status !== 200) return null;
      const body = (await res.json().catch(() => ({}))) as { items?: { name?: unknown }[]; next?: string | null };
      if (!Array.isArray(body.items)) return null;
      for (const w of body.items) if (typeof w.name === "string") names.add(w.name);
      if (!body.next) return names;
      cursor = body.next;
    }
    return null;
  } catch {
    return null;
  }
}
