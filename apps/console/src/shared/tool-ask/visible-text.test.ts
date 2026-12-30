import assert from "node:assert/strict";
import { test } from "node:test";
import { visible } from "./visible-text";

test("escapes a blank braille cell and marks with no letter or stacked past two", () => {
  assert.equal(visible("a\u2800b"), "a\\u{2800}b");
  assert.equal(visible("\u0301a .\u0301 \u0301"), "\\u{301}a .\\u{301} \\u{301}");
  assert.equal(visible("e\u0301\u0302\u0303\u0304"), "e\u0301\u0302\\u{303}\\u{304}");
});

test("leaves accented text and emoji as they are", () => {
  const plain = "café cafe\u0301 Vie\u0323\u0302t हिन्दी ❤\uFE0F 👩\u200D💻 👍🏽 ❤\uFE0F\u200D🔥 1\uFE0F\u20E3";
  assert.equal(visible(plain), plain);
  assert.equal(visible("a\u200Db x\uFE0F"), "a\\u{200D}b x\\u{FE0F}");
});

test("keeps one variation selector per emoji and a joiner only inside a real emoji", () => {
  const plain = "👨\u200D👩\u200D👧\u200D👦 👨🏽\u200D⚕\uFE0F 🏳\uFE0F\u200D🌈 ❤\uFE0F ©\uFE0F";
  assert.equal(visible(plain), plain);
  assert.equal(visible("❤\uFE0F\uFE0F\uFE0F"), "❤\uFE0F\\u{FE0F}\\u{FE0F}");
  assert.equal(visible("©\u200D®"), "©\\u{200D}®");
  assert.equal(visible("©\uFE0F\u200D®\uFE0F"), "©\uFE0F\\u{200D}®\uFE0F");
});

test("loads and spells the joiners out in a browser without the v flag", async () => {
  const real = globalThis.RegExp;
  globalThis.RegExp = new Proxy(real, {
    construct(target, args: [string, string?]) {
      if (args[1]?.includes("v")) throw new SyntaxError("Invalid flags");
      return new target(...args);
    },
  });
  try {
    const freshCopy = "./visible-text?without-v-flag";
    const old = (await import(freshCopy)) as { visible: typeof visible };
    assert.equal(old.visible("👩\u200D💻 ok"), "👩\\u{200D}💻 ok");
  } finally {
    globalThis.RegExp = real;
  }
});
