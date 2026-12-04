/** Seam: src/systems/thread/model/attachments: the precheck and the chip controller (upload state, ready-only refs). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createAttachments, precheck } from "../../../src/systems/thread/model/attachments.ts";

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
});

describe("attachment chips", () => {
	it("an empty or non-image file becomes an error chip and is never uploaded", async () => {
		const uploaded: string[] = [];
		const c = createAttachments(async (f) => { uploaded.push(f.name); return att(f); });
		c.add([file("e.png", "image/png", 0), file("n.txt", "text/plain", 4)]);
		await settle();
		assert.deepEqual(c.items().map((i) => i.status), ["error", "error"]);
		assert.deepEqual(uploaded, []);
		assert.equal(c.take(), null);
	});

	it("only ready refs go out; one still uploading holds the send", async () => {
		let release: () => void = () => {};
		const c = createAttachments((f) => f.name === "slow.png" ? new Promise((r) => { release = () => r(att(f)); }) : Promise.resolve(att(f)));
		c.add([file("fast.png", "image/png", 10), file("slow.png", "image/png", 10)]);
		await settle();
		assert.equal(c.take(), null);
		release();
		await settle();
		assert.deepEqual(c.take()?.map((a) => a.id), ["id-fast.png", "id-slow.png"]);
	});

	it("nothing is sent while an over-limit chip is there, and removing it frees the send", async () => {
		const c = createAttachments(async (f) => att(f));
		c.add([file("ok.png", "image/png", 10), file("big.png", "image/png", 6 * MIB)]);
		await settle();
		assert.equal(c.take(), null);
		c.remove(c.items().find((i) => i.status === "error")!.key);
		assert.deepEqual(c.take()?.map((a) => a.id), ["id-ok.png"]);
	});

	it("a failed upload shows its reason on the chip", async () => {
		const c = createAttachments(async () => { throw new Error("hub down"); });
		c.add([file("a.png", "image/png", 10)]);
		await settle();
		assert.deepEqual(c.items().map((i) => [i.status, i.error]), [["error", "hub down"]]);
	});

	it("restore brings sent attachments back as ready chips", () => {
		const c = createAttachments(async (f) => att(f));
		c.restore([{ id: "x", name: "x.png", mimeType: "image/png", size: 3 }]);
		assert.deepEqual(c.take()?.map((a) => a.id), ["x"]);
	});
});
