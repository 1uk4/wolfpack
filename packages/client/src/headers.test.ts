import { describe, expect, it } from "vitest";
import { HttpConsoleClient } from "./index.js";

// Header migration (work-wolfpack-4ANN6Hx), design 06 §1: every request carries Authorization: Bearer (when it has a token),
// X-Protocol-Version and X-Wolfpack-Client, and never X-API-Key. One check per request kind, on both the direct and the hub path.
type Seen = Record<string, string | null>;

function capture(): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const f: typeof fetch = async (_input, init) => {
    const h = new Headers(init?.headers);
    seen.push({ authorization: h.get("authorization"), version: h.get("x-protocol-version"), client: h.get("x-wolfpack-client"), apiKey: h.get("x-api-key") });
    return new Response("", { status: 500 }); // the answer does not matter: only the request is read
  };
  return { fetch: f, seen };
}

/** One call per request kind: JSON GET, JSON POST, byte upload, byte download, SSE stream. Errors are ignored. */
async function everyKind(c: HttpConsoleClient): Promise<void> {
  const ignore = () => undefined;
  await c.listWolves().catch(ignore);
  await c.submit("w/home", "hi").catch(ignore);
  await c.uploadAttachment("w/home", new Uint8Array([1]), { mimeType: "image/png", name: "a.png" }).catch(ignore);
  await c.getAttachment("w/home", "a1").catch(ignore);
  await c.watch("w/home").next().catch(ignore);
}

describe("request headers", () => {
  it("every request kind sends Bearer, X-Protocol-Version and X-Wolfpack-Client, and never X-API-Key (direct path)", async () => {
    const { fetch, seen } = capture();
    await everyKind(new HttpConsoleClient({ baseUrl: "http://wolf.test", token: "tok-w", client: "wolfpack-cli/1.2.3", fetch, maxStreamRetries: 0 }));
    expect(seen).toHaveLength(5);
    for (const s of seen) expect(s).toEqual({ authorization: "Bearer tok-w", version: "1", client: "wolfpack-cli/1.2.3", apiKey: null });
  });

  it("the hub path sends the hub token, and the default client id is wolfpack-client/<semver>", async () => {
    const { fetch, seen } = capture();
    const hub = { baseUrl: "http://hub.test", token: "tok-h", relay: true };
    await everyKind(new HttpConsoleClient({ baseUrl: "http://unused.test", token: "not-for-the-hub", hub, fetch, maxStreamRetries: 0 }));
    expect(seen).toHaveLength(5);
    for (const s of seen) expect(s).toEqual({ authorization: "Bearer tok-h", version: "1", client: "wolfpack-client/0.1.0", apiKey: null });
  });

  it("without a token no Authorization is sent, and a malformed client id is refused at construction", async () => {
    const { fetch, seen } = capture();
    await everyKind(new HttpConsoleClient({ baseUrl: "http://wolf.test", fetch, maxStreamRetries: 0 }));
    expect(seen.every((s) => s.authorization === null && s.apiKey === null && s.client !== null)).toBe(true);
    expect(() => new HttpConsoleClient({ baseUrl: "http://wolf.test", client: "not a client id" })).toThrow("name/semver");
  });
});
