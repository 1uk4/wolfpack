/** Seam: the release notes modal renders a hostile GitHub body safely, and falls back to the release link when the notes call fails (UP-01.10, UP-03.1). */
import { mountView, text, unmountView } from "../../testing/mount-view.tsx";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

const { ReleaseNotesDialog } = await import("./release-notes-dialog.tsx");

afterEach(unmountView);

const hostile = [
  "## What's new",
  "[bad](javascript:alert(1)) and [data](data:text/html;base64,AAAA) and [ok](https://example.com/x) and [mail](mailto:a@b.co)",
  "![tracker](https://evil.example/pixel.png)",
  "<script>alert(1)</script>",
].join("\n\n");

const show = (notes: () => Promise<unknown>) =>
  mountView(<ReleaseNotesDialog component="hubd" version="0.1.23" title="What's new: hubd" onClose={() => undefined} />, {
    hash: "#/",
    api: { updates: { notes } },
  });
const body = () => document.body.querySelector("[data-testid=release-notes]") as HTMLElement;

describe("release notes dialog", () => {
  it("renders a hostile body safely: no script, no remote image, only http(s) and mailto links", async () => {
    await show(async () => ({ component: "hubd", version: "0.1.23", status: "ok", body: hostile, url: "https://github.com/o/r/releases/tag/hubd%2Fv0.1.23" }));
    const b = body();
    assert.ok(b.querySelector("script") === null);
    assert.ok(b.querySelector("img") === null);
    assert.match(text(b), /tracker/);
    assert.match(text(b), /alert\(1\)/);
    const links = [...b.querySelectorAll("a")].filter((a) => a.textContent !== "View on GitHub");
    assert.deepEqual(links.map((a) => a.getAttribute("href")).sort(), ["https://example.com/x", "mailto:a@b.co"]);
    for (const a of links) {
      assert.equal(a.getAttribute("target"), "_blank");
      assert.match(a.getAttribute("rel") ?? "", /noopener/);
    }
    assert.match(text(b), /bad/);
    assert.match(text(b), /data/);
  });

  it("says a version has no release notes, with no link", async () => {
    await show(async () => ({ component: "hubd", version: "0.1.23", status: "none" }));
    assert.match(text(body()), /There are no release notes for this version\./);
    assert.ok(body().querySelector("a") === null);
  });

  it("links to no release page when the call fails for a testing version", async () => {
    await mountView(<ReleaseNotesDialog component="hubd" version="0.9.0-main.5" title="What's new" onClose={() => undefined} />, {
      hash: "#/",
      api: {
        updates: {
          notes: async () => {
            throw new Error("down");
          },
        },
      },
    });
    assert.match(text(body()), /could not be loaded/);
    assert.ok(body().querySelector("a") === null);
  });

  it("shows the release link when the notes call fails", async () => {
    await show(async () => {
      throw new Error("down");
    });
    const b = body();
    assert.match(text(b), /could not be loaded/);
    const a = [...b.querySelectorAll("a")].find((x) => x.textContent === "View on GitHub");
    assert.match(a?.getAttribute("href") ?? "", /^https:\/\/github\.com\/.*releases\/tag\/hubd%2Fv0\.1\.23$/);
  });
});
