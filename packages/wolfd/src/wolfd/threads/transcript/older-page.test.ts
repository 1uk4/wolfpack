import { describe, expect, it } from "vitest";
import { pageInfo } from "./older-page.js";

describe("pageInfo", () => {
  it("does not promise more for a page it has no cursor into", () => {
    expect(pageInfo({ start: 0, end: 0, hasMore: false }, true)).toEqual({ hasMore: false });
  });
});
