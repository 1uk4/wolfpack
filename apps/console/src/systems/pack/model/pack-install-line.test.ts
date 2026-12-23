import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { guessHubAddress, installHubUrl, installLine } from "./index.ts";

describe("install line for a new machine", () => {
  it("quotes the URL and code exactly as the CLI's machine add does", () => {
    assert.equal(
      installLine("https://hub.tail1234.ts.net", "ABCD-1234"),
      "curl -fsSL 'https://hub.tail1234.ts.net/v1/install' | sh -s -- --hub 'https://hub.tail1234.ts.net' --code 'ABCD-1234'",
    );
  });
  it("uses a reachable origin without a trailing slash", () => {
    assert.deepEqual(installHubUrl("https://hub.tail1234.ts.net/"), { url: "https://hub.tail1234.ts.net" });
  });
  it("refuses a loopback origin with the plain Tailscale warning", () => {
    for (const o of ["http://127.0.0.1:3230", "http://localhost:3231", "http://[::1]:3230"])
      assert.deepEqual(installHubUrl(o), { problem: "This address only works on this computer. Use the hub's Tailscale address." });
  });
  it("treats 0.0.0.0 and an IPv4-mapped loopback as this computer", () => {
    for (const o of ["http://0.0.0.0:3230", "http://[::ffff:127.0.0.1]:3230"])
      assert.deepEqual(installHubUrl(o), { problem: "This address only works on this computer. Use the hub's Tailscale address." });
  });
  it("refuses plain http on a public address but allows it on a private one", () => {
    assert.deepEqual(installHubUrl("http://hub.example.com"), {
      problem: "Plain http on a public address would send the pairing code unencrypted. Use an https address.",
    });
    assert.deepEqual(installHubUrl("http://100.64.1.2:3230"), { url: "http://100.64.1.2:3230" });
  });
  it("refuses a non-http protocol with the protocol message", () => {
    assert.deepEqual(installHubUrl("ftp://hub.example.com"), { problem: "The hub address must start with http:// or https://." });
  });
  it("refuses an origin with characters that break the quoting", () => {
    assert.ok("problem" in installHubUrl("https://hub.example/a'b"));
  });
});

describe("Hub address prefill", () => {
  it("prefers the last typed address, then a reachable origin, else empty", () => {
    assert.equal(guessHubAddress("https://mine.ts.net", "https://hub.example"), "https://mine.ts.net");
    assert.equal(guessHubAddress(null, "https://hub.example"), "https://hub.example");
    assert.equal(guessHubAddress(null, "http://127.0.0.1:3230"), "");
    assert.equal(guessHubAddress("  ", "http://localhost:3231"), "");
  });
});
