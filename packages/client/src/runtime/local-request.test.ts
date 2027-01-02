import { describe, expect, it } from "vitest";
import { localRequestRefusal } from "./local-request.js";

const refused = (headers: Record<string, string>, names: string[] = []) => localRequestRefusal({ headers }, { names }) !== undefined;

describe("localRequestRefusal", () => {
  it("accepts an IPv4-mapped connected address under its plain IPv4 spelling, as Host and as Origin", () => {
    const headers = { host: "127.0.0.2:7000", origin: "http://127.0.0.2:7000" };
    expect(refused(headers)).toBe(true);
    expect(refused(headers, ["::ffff:127.0.0.2"])).toBe(false);
  });

  const host = "127.0.0.1:7000";

  it("without Sec-Fetch-Site, serves only a page whose Origin is the Host itself", () => {
    expect(refused({ host, origin: "http://127.0.0.1:7000" })).toBe(false);
    for (const origin of ["http://127.0.0.1:3000", "http://localhost:7000", "http://127.0.0.1", "null"])
      expect([origin, refused({ host, origin })]).toEqual([origin, true]);
  });

  it("with Sec-Fetch-Site, serves same-origin and none only, whatever the Origin says", () => {
    for (const site of ["same-origin", "none"]) expect(refused({ host, origin: "http://127.0.0.1:3000", "sec-fetch-site": site })).toBe(false);
    for (const site of ["same-site", "cross-site", ""]) {
      expect([site, refused({ host, "sec-fetch-site": site })]).toEqual([site, true]);
      expect([site, refused({ host, origin: "http://127.0.0.1:7000", "sec-fetch-site": site })]).toEqual([site, true]);
    }
  });

  it("serves a caller that sends neither header", () => {
    expect(refused({ host })).toBe(false);
  });
});
