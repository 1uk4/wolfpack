/** Seam: src/systems/thread/model/attachments: the precheck and the chip controller (upload state, ready-only refs). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAttachments, localBlob, LOCAL_MAX, precheck } from "./attachments.ts";

const file = (name: string, type: string, bytes: number): File => ({ name, type, size: bytes }) as File;
const MIB = 1024 * 1024;
const att = (f: File) => ({ id: `id-${f.name}`, name: f.name, mimeType: f.type, size: f.size });
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("precheck", () => {
  it("accepts images up to 5 MiB and refuses empty, non-image, oversize and the ninth file", () => {
    assert.deepEqual(precheck(file("a.png", "image/png", 5 * MIB), 0), { ok: true });
    assert.equal(precheck(file("a.png", "image/png", 0), 0).ok, false);
    assert.deepEqual(precheck(file("a.pdf", "application/pdf", 10), 0), { ok: false, reason: "Only images can be attached." });
    assert.deepEqual(precheck(file("a.png", "image/png", 5 * MIB + 1), 0), { ok: false, reason: "Larger than 5 MiB." });
    assert.deepEqual(precheck(file("a.png", "image/png", 10), 8), { ok: false, reason: "At most 8 images per message." });
  });

  it("accepts only png, jpeg, gif and webp: no svg, no tiff", () => {
    for (const t of ["image/png", "image/jpeg", "image/gif", "image/webp"]) assert.deepEqual(precheck(file("a", t, 10), 0), { ok: true }, t);
    for (const t of ["image/svg+xml", "image/tiff"])
      assert.deepEqual(precheck(file("a", t, 10), 0), { ok: false, reason: "Only PNG, JPEG, GIF and WebP images can be attached." }, t);
  });
});

describe("attachment chips", () => {
  it("keeps the local bytes of at most LOCAL_MAX uploads, oldest evicted first", async () => {
    const c = createAttachments(async (f) => att(f));
    const total = LOCAL_MAX + 1;
    for (let i = 0; i < total; i += 8) {
      c.add(Array.from({ length: Math.min(8, total - i) }, (_, k) => file(`f${i + k}`, "image/png", 10)));
      await settle();
      c.clear();
    }
    assert.equal(localBlob("id-f0"), undefined);
    assert.equal(localBlob(`id-f${LOCAL_MAX}`)?.size, 10);
  });

  it("one image listed twice in one add is one chip; two different images with the same name are two", async () => {
    const c = createAttachments(async (f) => att(f));
    const shot = file("image.png", "image/png", 10);
    c.add([shot, shot]);
    assert.equal(c.items().length, 1);
    c.add([file("image.png", "image/png", 20), file("image.png", "image/png", 30)]);
    assert.equal(c.items().length, 3);
  });

  it("an empty or non-image file becomes an error chip and is never uploaded", async () => {
    const uploaded: string[] = [];
    const c = createAttachments(async (f) => {
      uploaded.push(f.name);
      return att(f);
    });
    c.add([file("e.png", "image/png", 0), file("n.txt", "text/plain", 4)]);
    await settle();
    assert.deepEqual(
      c.items().map((i) => i.status),
      ["error", "error"],
    );
    assert.deepEqual(uploaded, []);
    assert.equal(c.take(), null);
  });

  it("only ready refs go out; one still uploading holds the send", async () => {
    let release: () => void = () => {};
    const c = createAttachments((f) =>
      f.name === "slow.png"
        ? new Promise((r) => {
            release = () => r(att(f));
          })
        : Promise.resolve(att(f)),
    );
    c.add([file("fast.png", "image/png", 10), file("slow.png", "image/png", 10)]);
    await settle();
    assert.equal(c.take(), null);
    release();
    await settle();
    assert.deepEqual(
      c.take()?.map((a) => a.id),
      ["id-fast.png", "id-slow.png"],
    );
  });

  it("nothing is sent while an over-limit chip is there, and removing it frees the send", async () => {
    const c = createAttachments(async (f) => att(f));
    c.add([file("ok.png", "image/png", 10), file("big.png", "image/png", 6 * MIB)]);
    await settle();
    assert.equal(c.take(), null);
    c.remove(c.items().find((i) => i.status === "error")!.key);
    assert.deepEqual(
      c.take()?.map((a) => a.id),
      ["id-ok.png"],
    );
  });

  it("a failed upload shows its reason on the chip", async () => {
    const c = createAttachments(async () => {
      throw new Error("hub down");
    });
    c.add([file("a.png", "image/png", 10)]);
    await settle();
    assert.deepEqual(
      c.items().map((i) => [i.status, i.error]),
      [["error", "hub down"]],
    );
  });

  it("restore brings sent attachments back as ready chips", () => {
    const c = createAttachments(async (f) => att(f));
    c.restore([{ id: "x", name: "x.png", mimeType: "image/png", size: 3 }]);
    assert.deepEqual(
      c.take()?.map((a) => a.id),
      ["x"],
    );
  });

  const stamped = (name: string, bytes: number, lastModified: number): File => ({ name, type: "image/png", size: bytes, lastModified }) as File;

  it("the same file added in two separate calls is one chip; a removed file can be added again", () => {
    const c = createAttachments(async (f) => att(f));
    c.add([stamped("pic.png", 10, 111)]);
    c.add([stamped("pic.png", 10, 111)]);
    assert.equal(c.items().length, 1);
    c.remove(c.items()[0]!.key);
    c.add([stamped("pic.png", 10, 111)]);
    assert.equal(c.items().length, 1);
  });

  it("files with the same name but a different size or lastModified are separate chips", () => {
    const c = createAttachments(async (f) => att(f));
    c.add([stamped("pic.png", 10, 111)]);
    c.add([stamped("pic.png", 11, 111)]);
    c.add([stamped("pic.png", 10, 222)]);
    assert.equal(c.items().length, 3);
  });
});
