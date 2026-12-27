import { describe, expect, it } from "vitest";
import { localRequestRefusal } from "./local-request.js";

const refused = (headers: Record<string, string>, names: string[] = []) => localRequestRefusal({ headers }, { names }) !== undefined;

describe("localRequestRefusal", () => {
  it("accepts an IPv4-mapped connected address under its plain IPv4 spelling, as Host and as Origin", () => {
    const headers = { host: "127.0.0.2:7000", origin: "http://127.0.0.2:3000" };
    expect(refused(headers)).toBe(true);
    expect(refused(headers, ["::ffff:127.0.0.2"])).toBe(false);
  });
});
