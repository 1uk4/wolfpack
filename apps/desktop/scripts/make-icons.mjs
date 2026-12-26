// Renders icon.ico and icon.png from icon-flat.svg.
//   node scripts/make-icons.mjs [dir]
// dir (default: ../build) holds icon-flat.svg (made by packages/devtools/src/gen/gen-wolf-icons.mjs at the repo root) and receives the outputs.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { Resvg } = createRequire(import.meta.url)("@resvg/resvg-js");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, "build");
const svg = readFileSync(path.join(dir, "icon-flat.svg"), "utf8");
const render = (size) => new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng();

// ICO: 6-byte header, 16-byte directory entry per image, then the PNG payloads.
const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes.map(render);
const header = Buffer.alloc(6);
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(sizes.length, 4);
let offset = header.length + 16 * sizes.length;
const entries = sizes.map((size, i) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(size === 256 ? 0 : size, 0);
  e.writeUInt8(size === 256 ? 0 : size, 1);
  e.writeUInt16LE(1, 4); // planes
  e.writeUInt16LE(32, 6); // bits per pixel
  e.writeUInt32LE(images[i].length, 8);
  e.writeUInt32LE(offset, 12);
  offset += images[i].length;
  return e;
});
const ico = Buffer.concat([header, ...entries, ...images]);
writeFileSync(path.join(dir, "icon.ico"), ico);
console.log(`icon.ico ${ico.length} bytes`);

const png = render(512);
writeFileSync(path.join(dir, "icon.png"), png);
console.log(`icon.png ${png.length} bytes`);
