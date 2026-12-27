import { expect, it } from "vitest";
import { dayCutoff, dayKey } from "./index.js";

it("the 30-day window starts 29 days before the current day", () => {
  const now = 100 * 86_400_000 + 5;
  expect(dayKey(now)).toBe("100");
  expect(dayCutoff(now)).toBe(71);
});
