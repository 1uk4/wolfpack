import { describe, expect, it } from "vitest";
import { toExit } from "../cli/errors.js";
import { callMaintenance } from "./hub-maintenance.js";
import type { ResolveDeps } from "../cli/resolve.js";

const deps = (fetch: typeof globalThis.fetch): ResolveDeps => ({
  home: "/nonexistent-home",
  tokens: { env: {}, home: "/nonexistent-home", platform: "linux", exec: () => ({ status: 1, stdout: "" }) },
  fetch,
});
const ctx = { hub: "http://hub.test", token: "t0k", json: false, yes: true };

describe("hub maintenance routes", () => {
  it("a hub without the route exits 6 with `not_ready`", async () => {
    const f: typeof fetch = async () => new Response("", { status: 404 });
    const err = await callMaintenance(ctx, "kb-retire", { ids: ["a"] }, deps(f)).catch((e: unknown) => e);
    expect(toExit(err)).toMatchObject({ code: "not_ready", exitCode: 6 });
    expect(toExit(err).message).toMatch(/does not serve/);
  });

  it("a 404 with an HTML body (no hub error code) is not_ready", async () => {
    const f: typeof fetch = async () => new Response("<html>Not Found</html>", { status: 404 });
    const err = await callMaintenance(ctx, "rebuild", {}, deps(f)).catch((e: unknown) => e);
    expect(toExit(err)).toMatchObject({ code: "not_ready", exitCode: 6 });
  });

  it("405 and 501 and a 404 with no hub error code are not_ready; a 404 with a hub error code passes it through", async () => {
    const run = (res: () => Response) =>
      callMaintenance(ctx, "rebuild", {}, deps((async () => res()) as unknown as typeof fetch)).catch((e: unknown) => toExit(e));
    expect(await run(() => new Response("{}", { status: 404 }))).toMatchObject({ code: "not_ready", exitCode: 6 });
    expect(await run(() => new Response("", { status: 405 }))).toMatchObject({ code: "not_ready", exitCode: 6 });
    expect(await run(() => new Response("", { status: 501 }))).toMatchObject({ code: "not_ready", exitCode: 6 });
    expect(await run(() => Response.json({ error: { code: "not_found", message: "no such domain" } }, { status: 404 }))).toMatchObject({
      code: "not_found",
      exitCode: 3,
      message: "no such domain",
    });
  });

  it("an unreachable hub is unavailable and a non-JSON 200 is failed with a clear message", async () => {
    const down = await callMaintenance(
      ctx,
      "rebuild",
      {},
      deps((async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch),
    ).catch((e: unknown) => toExit(e));
    expect(down).toMatchObject({ code: "unavailable", exitCode: 1 });
    const html = await callMaintenance(
      ctx,
      "rebuild",
      {},
      deps((async () => new Response("<html>proxy</html>", { status: 200 })) as unknown as typeof fetch),
    ).catch((e: unknown) => toExit(e));
    expect(html).toMatchObject({ code: "failed" });
    expect((html as { message: string }).message).toMatch(/not JSON/);
  });

  it("posts the op body to /v1/hub/maintenance/<op> with the bearer token and returns the JSON", async () => {
    let seen: { url: string; auth: string | null; body: string } | undefined;
    const f: typeof fetch = async (url, init) => {
      seen = { url: String(url), auth: new Headers(init?.headers).get("authorization"), body: String(init?.body) };
      return Response.json({ plan: "p1" });
    };
    const out = await callMaintenance(ctx, "rebuild", { sub: "preview", domain: "wolfpack" }, deps(f));
    expect(out).toEqual({ plan: "p1" });
    expect(seen).toEqual({ url: "http://hub.test/v1/hub/maintenance/rebuild", auth: "Bearer t0k", body: '{"sub":"preview","domain":"wolfpack"}' });
  });

  it("maps a hub error body to its code and exit (stale plan exits 5)", async () => {
    const f: typeof fetch = async () => Response.json({ error: { code: "conflict", message: "plan is stale" } }, { status: 409 });
    const err = await callMaintenance(ctx, "rebuild", { sub: "apply" }, deps(f)).catch((e: unknown) => e);
    expect(toExit(err)).toMatchObject({ code: "conflict", exitCode: 5, message: "plan is stale" });
  });
});
