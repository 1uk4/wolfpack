import { describe, expect, it } from "vitest";
import { redactor } from "./redact.js";

const KEY = "test-key?>~0123456789";
const BASE64 = "dGVzdC1rZXk/Pn4wMTIzNDU2Nzg5";
const BASE64URL = "dGVzdC1rZXk_Pn4wMTIzNDU2Nzg5";
const hide = (value: string, key = KEY) => redactor(key).text(value);

describe("encoded forms of a key", () => {
  it.each([
    ["base64", `a ${BASE64} b`, "a [hidden] b"],
    ["base64url", `a ${BASE64URL} b`, "a [hidden] b"],
    ["base64 inside a longer text, offset 1", "QmVhcmVyIHRlc3Qta2V5Pz5+MDEyMzQ1Njc4OQ==", "QmVhcmVyIH[hidden]Q=="],
    ["base64 inside a longer text, offset 0", "bWU6dGVzdC1rZXk/Pn4wMTIzNDU2Nzg5", "bWU6[hidden]"],
    ["base64url inside a longer text, offset 2", "dXNlcjp0ZXN0LWtleT8-fjAxMjM0NTY3ODk", "dXNlcjp[hidden]k"],
    ["base64 wrapped onto lines", `${BASE64.slice(0, 10)}\r\n${BASE64.slice(10)}\n`, "[hidden]\n"],
    ["base64 with unseen characters", `${BASE64.slice(0, 5)}\u200b${BASE64.slice(5)}`, "[hidden]"],
    ["base64 that is then URL-encoded", `q=${BASE64.replace("/", "%2F")}&x`, "q=[hidden]&x"],
    ["URL encoding, some characters", "k=test-key%3F%3E~0123456789&x", "k=[hidden]&x"],
    ["URL encoding, lower-case hex", "k=test-key%3f%3e%7e0123456789", "k=[hidden]"],
    ["URL encoding, every character", `<${[...KEY].map((c) => `%${c.charCodeAt(0).toString(16)}`).join("")}>`, "<[hidden]>"],
    ["URL encoding broken across lines", "test-key%3\nF%3E~0123456789.", "[hidden]."],
    ["plain and encoded together", `${KEY} ${BASE64} ${KEY}`, "[hidden] [hidden] [hidden]"],
  ])("hides %s", (_, value, expected) => {
    expect(hide(value)).toBe(expected);
  });

  it("hides a form-encoded key that has spaces", () => {
    expect(hide("p=open+sesame%200123&y", "open sesame 0123")).toBe("p=[hidden]&y");
  });

  it("hides encoded forms in nested values and names", () => {
    expect(redactor(KEY).deep({ [BASE64]: [BASE64URL] })).toEqual({ "[hidden]": ["[hidden]"] });
  });

  it("hides encoded forms from 8 bytes, and only the plain form below that", () => {
    expect(hide("YWJjZGVmZ2g= abcd%65fgh", "abcdefgh")).toBe("[hidden]g= [hidden]");
    expect(hide("YWJjZGVmZw== abcd%65fg abcdefg", "abcdefg")).toBe("YWJjZGVmZw== abcd%65fg [hidden]");
  });

  it.each([
    ["an image", "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="],
    ["a hash", "sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="],
    ["someone else's token", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"],
    ["ordinary URLs", "https://example.com/a%20b/c?q=test-key%3F&r=50%25+off%zz%"],
  ])("leaves %s exactly as it is", (_, value) => {
    expect(hide(value)).toBe(value);
  });

  it("returns the text unchanged for an empty key", () => {
    expect(hide("some text", "")).toBe("some text");
  });

  it("hides a short key repeated many times", () => {
    expect(hide("ab ".repeat(100_000), "ab")).toBe("[hidden] ".repeat(100_000));
  });
});
