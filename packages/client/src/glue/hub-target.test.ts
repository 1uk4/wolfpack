import { describe, expect, it } from "vitest";
import { hubTargetFromEnv } from "./hub-target.js";

describe("hubTargetFromEnv", () => {
  it("reads WOLFPACK_HUB_URL / WOLFPACK_HUB_KEY; no URL = no hub", () => {
    expect(hubTargetFromEnv({})).toBeUndefined();
    expect(hubTargetFromEnv({ WOLFPACK_HUB_URL: " " })).toBeUndefined();
    expect(hubTargetFromEnv({ WOLFPACK_HUB_URL: "http://h:1", WOLFPACK_HUB_TOKEN: "k" })).toEqual({ baseUrl: "http://h:1", token: "k" });
    // the removed shared key is not read
    expect(hubTargetFromEnv({ WOLFPACK_HUB_URL: "http://h:1", WOLFPACK_HUB_KEY: "k" })).toEqual({ baseUrl: "http://h:1", token: undefined });
  });
});

describe("hubTargetFromEnv with the Work endpoint fallback", () => {
  it("falls back to WORK_ENDPOINT (the hub's base URL) with the Work token; the hub env wins; no token gives no hub", () => {
    const work = { endpoint: "http://100.1.2.3:3150", token: "wk" };
    expect(hubTargetFromEnv({}, work)).toEqual({ baseUrl: "http://100.1.2.3:3150", token: "wk" });
    expect(hubTargetFromEnv({}, { ...work, endpoint: `${work.endpoint}/` })).toEqual({ baseUrl: "http://100.1.2.3:3150", token: "wk" });
    expect(hubTargetFromEnv({ WOLFPACK_HUB_URL: "http://h:1", WOLFPACK_HUB_TOKEN: "k" }, work)).toEqual({ baseUrl: "http://h:1", token: "k" });
    expect(hubTargetFromEnv({}, { endpoint: work.endpoint })).toBeUndefined();
  });
});
