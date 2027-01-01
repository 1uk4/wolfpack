/** Seam: src/shared/app/local-fetch (localFetch): a hubless pack never sends hub-only routes to wolfd. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { localFetch } from "./local-fetch.ts";

describe("localFetch", () => {
  it("answers hub-only routes 404 without a request and passes thread routes through", async () => {
    const sent: string[] = [];
    const f = localFetch((async (u: unknown) => {
      sent.push(String(u));
      return new Response("{}");
    }) as typeof fetch);
    for (const p of [
      "/v1/presence",
      "/v1/push",
      "/v1/pack/health",
      "/v1/needs-you",
      "/v1/machines",
      "/v1/prefs/console.sidebar",
      "/v1/models?wolf=scout",
      "/v1/updates",
      "/v1/activity/history?actor=scout&limit=200",
      "/v1/events?types=work.*&activity=1",
    ]) {
      assert.equal((await f(`http://127.0.0.1:3952${p}`)).status, 404, p);
    }
    assert.equal(
      (
        await f("http://127.0.0.1:3952/v1/threads/scout%2Fhome/submit", {
          method: "POST",
        })
      ).status,
      200,
    );
    assert.deepEqual(sent, ["http://127.0.0.1:3952/v1/threads/scout%2Fhome/submit"]);
  });
});
