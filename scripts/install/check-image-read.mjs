/**
 * Release check (work-wolfpack-TJwpHzb): a bundled wolfd, run where it lies, must shrink an image over the read tool's limits. Nothing is
 * copied: a caller whose bundle has node_modules above it must also check that the wasm file is beside wolfd. Used by check-install-bundle.mjs
 * and the desktop app's check-app.mjs.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";

const chunk = (type, data) => {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
};

/** A black RGB PNG of the given size. */
function blackPng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8); // 8 bits per channel, RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** Returns wolfd's "<from> -> <to>" line; throws with its error when it cannot resize. */
export function checkImageRead(node, wolfd, env = process.env) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "image-check-"));
  try {
    const image = path.join(dir, "large.png");
    writeFileSync(image, blackPng(2600, 2400));
    const r = spawnSync(node, [wolfd, "--check-image", image], { cwd: dir, env, encoding: "utf8", timeout: 60_000 });
    const found = /^wolfd: image (.+)$/m.exec(r.stdout ?? "");
    if (r.status !== 0 || !found) throw new Error((r.stderr || r.stdout || String(r.error)).trim().slice(0, 600));
    return found[1];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
