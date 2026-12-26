/** Seam: scripts/make-icons.mjs CLI (a temp dir with a fixture SVG). Misses how the icon looks. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const desktop = path.resolve(__dirname, "..");
const PNG_SIG = "89504e470d0a1a0a";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "desktop-build-"));

it("make-icons writes a 7-entry ico with correct directory and a 512px png", () => {
  const dir = tmp();
  fs.writeFileSync(
    path.join(dir, "icon-flat.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#123456"/></svg>',
  );
  execFileSync("node", [path.join(desktop, "scripts", "make-icons.mjs"), dir], { stdio: "pipe" });
  const ico = fs.readFileSync(path.join(dir, "icon.ico"));
  expect(ico.readUInt16LE(2)).toBe(1);
  expect(ico.readUInt16LE(4)).toBe(7);
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  sizes.forEach((size, i) => {
    const e = 6 + 16 * i;
    expect(ico[e]).toBe(size === 256 ? 0 : size);
    const len = ico.readUInt32LE(e + 8);
    const off = ico.readUInt32LE(e + 12);
    expect(ico.subarray(off, off + 8).toString("hex")).toBe(PNG_SIG);
    expect(ico.readUInt32BE(off + 16)).toBe(size);
    expect(off + len).toBeLessThanOrEqual(ico.length);
  });
  const png = fs.readFileSync(path.join(dir, "icon.png"));
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512]);
});
