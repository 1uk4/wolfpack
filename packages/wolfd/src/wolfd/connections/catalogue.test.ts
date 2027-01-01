import { describe, expect, it } from "vitest";
import { catalogueBody } from "./catalogue.js";

const listing = (count: number, name: (i: number) => string) => ({
  tools: Array.from({ length: count }, (_, i) => ({ name: name(i), hash: "a".repeat(64), definition: { description: "€".repeat(1000) } })),
  dropped: [{ name: "twice", reason: "duplicate" as const }],
});
const bytes = (body: unknown) => Buffer.byteLength(JSON.stringify(body));

describe("published tool list", () => {
  it("shortens descriptions before dropping tools to fit the hub's limit in bytes", () => {
    const body = catalogueBody(
      listing(1000, (i) => `tool-${i}`),
      "2026-01-01T00:00:00.000Z",
    );
    expect(bytes(body)).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(body.tools).toHaveLength(1000);
    expect(body.tools[0]!.description.length).toBeGreaterThan(500);
    expect(body.omitted).toBe(1);
  });

  it("counts every tool it cannot publish", () => {
    const body = catalogueBody(
      listing(1002, (i) => (i ? `tool-${i}` : "bad\nname")),
      "2026-01-01T00:00:00.000Z",
    );
    expect(body.tools).toHaveLength(1000);
    expect(body.omitted).toBe(3);
  });
});
