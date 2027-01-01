import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const PROGRAMS = [
  ["packages/helper/src/main.ts", "helper.mjs"],
  ["packages/helper/src/install/main.ts", "install.mjs"],
  ["packages/helper/src/confirm/main.ts", "confirm.mjs"],
];
const UNITS = ["wolfpack-helper.service", "wolfpack-helper-confirm.socket"];

export function sumLines(files) {
  return files.map(([name, data]) => `${createHash("sha256").update(data).digest("hex")}  ${name}\n`).join("");
}

export function nodeSumLines(installScript) {
  const pin = (name, pattern) => {
    const value = new RegExp(`^${name}="(${pattern})"$`, "m").exec(installScript)?.[1];
    if (!value) throw new Error(`bundle: install-script.ts has no ${name}`);
    return value;
  };
  const version = pin("NODE_VERSION", "[0-9.]+");
  return ["x64", "arm64"].map((arch) => `${pin(`SHA_NODE_LINUX_${arch.toUpperCase()}`, "[0-9a-f]{64}")}  node-v${version}-linux-${arch}.tar.gz\n`).join("");
}

export async function buildHelper({ esbuild, common, root, top }) {
  const dir = path.join(top, "helper");
  mkdirSync(dir, { recursive: true });
  for (const [entry, file] of PROGRAMS) await esbuild.build({ ...common, entryPoints: [path.join(root, entry)], outfile: path.join(dir, file) });
  for (const unit of UNITS) cpSync(path.join(root, "packages/helper/systemd", unit), path.join(dir, unit));
  const files = [...PROGRAMS.map(([, file]) => file), ...UNITS].map((name) => [name, readFileSync(path.join(dir, name))]);
  const installScript = readFileSync(path.join(root, "packages/hubd/src/server/pages/install-script.ts"), "utf8");
  const sums = sumLines(files) + nodeSumLines(installScript);
  writeFileSync(path.join(dir, "SHA256SUMS"), sums);
  return createHash("sha256").update(sums).digest("hex");
}
