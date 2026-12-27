import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script
import { buildFrame } from "./shots.mjs";

describe("buildFrame", () => {
  it("puts before and after side by side per view as data URIs, escaping the title", () => {
    const html = buildFrame({
      title: "A <b>",
      shots: [{ view: "390", before: Buffer.from("x"), after: Buffer.from("y") }],
    });
    expect(html).toContain("<title>A &lt;b&gt;</title>");
    expect(html).toContain("<h2>390px</h2>");
    expect(html).toContain("data:image/png;base64,eA==");
    expect(html).toContain("data:image/png;base64,eQ==");
    expect(html.indexOf("Before")).toBeLessThan(html.indexOf("After"));
  });
});
