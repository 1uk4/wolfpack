/** The port's receipt read: a hub page as typed receipts, an older hub's `curated`-only answer, and an unreachable hub as unknown (not empty). */
import { describe, expect, it } from "vitest";
import { readReceipts } from "./receipts.js";

const hubWith = (answer: () => Response | Promise<Response>, seen: string[] = []) => ({
  baseUrl: "http://hub.invalid",
  fetch: (async (url: string) => {
    seen.push(url);
    return answer();
  }) as unknown as typeof fetch,
});

describe("readReceipts", () => {
  it("reads a hub page as typed receipts and always names the wolf", async () => {
    const seen: string[] = [];
    const receipt = { id: "alpha-aaaaaaaaaa", denTopicId: "alpha", hashTag: "aaaaaaaaaa", workspace: "demo", decision: "merge", targetId: "kb-demo-a1b2c3d" };
    const r = await readReceipts(
      undefined,
      hubWith(() => Response.json({ curated: ["alpha"], receipts: [receipt], next: "alpha-aaaaaaaaaa" }), seen),
      { wolf: "ranger", limit: 1 },
    );
    expect(r).toEqual({ receipts: [receipt], next: "alpha-aaaaaaaaaa", source: "hub", curated: ["alpha"] }); // the first page keeps the old curated list (the crawl preview reads it)
    expect(seen).toEqual(["http://hub.invalid/v1/contributions/receipts?wolf=ranger&limit=1"]);
  });

  it("an older hub that answers only `curated` gives no receipts and the old list", async () => {
    const r = await readReceipts(
      undefined,
      hubWith(() => Response.json({ curated: ["alpha", "beta"] })),
      { wolf: "ranger" },
    );
    expect(r).toEqual({ receipts: [], source: "hub", curated: ["alpha", "beta"] });
  });

  it("an unreachable or failing hub is unknown (null), never an empty page", async () => {
    expect(
      await readReceipts(
        undefined,
        hubWith(() => {
          throw new Error("ECONNREFUSED");
        }),
        { wolf: "ranger" },
      ),
    ).toBeNull();
    expect(
      await readReceipts(
        undefined,
        hubWith(() => new Response("{}", { status: 400 })),
        { wolf: "ranger" },
      ),
    ).toBeNull();
  });
});
