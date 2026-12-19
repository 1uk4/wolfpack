import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zodContract } from "./zod-contract.js";

describe("zodContract", () => {
  it("renders an object with limits, optionality, enums and unions", () => {
    const schema = z.object({
      title: z.string().min(3).max(40).describe("the title"),
      count: z.number().int().min(1),
      ratio: z.number().max(1).optional(),
      kind: z.enum(["x", "y"]),
      items: z.array(z.literal("k")).default([]),
      bag: z.record(z.string(), z.boolean()),
      either: z.union([z.string(), z.null()]),
      pre: z.preprocess((v) => v, z.string()),
    });
    expect(zodContract(schema)).toEqual({
      type: "object",
      properties: {
        title: { type: "string", minLength: 3, maxLength: 40, description: "the title" },
        count: { type: "integer", minimum: 1 },
        ratio: { type: "number", maximum: 1 },
        kind: { enum: ["x", "y"] },
        items: { type: "array", items: { const: "k" } },
        bag: { type: "object", additionalProperties: { type: "boolean" } },
        either: { anyOf: [{ type: "string" }, {}] },
        pre: { type: "string" },
      },
      required: ["title", "count", "kind", "bag", "either", "pre"],
    });
  });
});
