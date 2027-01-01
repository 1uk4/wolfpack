import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { CODE_FILES, CONFIRM, LIB, SOCKET_UNIT, SUMS, UNIT_FILES, WORK } from "./layout.js";
import { Refusal, type Sys } from "./sys.js";

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export function unsafePart(sys: Pick<Sys, "stat">, path: string): { part: string; missing: boolean } | undefined {
  for (let part = path; ; part = dirname(part)) {
    const s = sys.stat(part);
    if (!s) return { part, missing: true };
    if (s.kind === "link" || s.uid !== 0 || (s.mode & 0o022) !== 0) return { part, missing: false };
    if (part === dirname(part)) return undefined;
  }
}

export function requireRootOnly(sys: Pick<Sys, "stat">, path: string): void {
  const unsafe = unsafePart(sys, path);
  if (!unsafe) return;
  if (unsafe.missing) throw new Refusal(`${unsafe.part} does not exist.`);
  throw new Refusal(
    `${unsafe.part} can be changed by someone other than root, so nothing from ${path} is used. Put the files in a new folder that only root can write, such as one under /root.`,
  );
}

function listed(sys: Sys, path: string): Map<string, string> {
  const rows = sys
    .read(path)
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => /^([0-9a-f]{64}) {2}([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(line));
  if (rows.some((row) => !row)) throw new Refusal(`The checksum list is not readable. Download the files again.`);
  return new Map(rows.map((row) => [row![2]!, row![1]!]));
}

export function stageVersion(sys: Sys, from: string, typed: string): () => string {
  const staging = join(WORK, "staging");
  requireRootOnly(sys, from);
  sys.remove(staging);
  sys.mkdir(staging, 0o700);
  const take = (name: string) => {
    requireRootOnly(sys, join(from, name));
    sys.copy(join(from, name), join(staging, name), 0o600);
    return sys.read(join(staging, name));
  };
  const sums = sha256(take(SUMS));
  if (sums !== typed.trim().toLowerCase()) {
    throw new Refusal("The checksum you typed does not match the files in the folder. Nothing was changed. Download them again and compare.");
  }
  const files = listed(sys, join(staging, SUMS));
  const extra = sys.list(from).find((name) => name !== SUMS && !files.has(name));
  if (extra !== undefined) {
    const shown = extra.replaceAll(/[^A-Za-z0-9._-]/g, "?");
    throw new Refusal(`${shown} is not in the checksum list. Nothing was changed. Use a new folder holding only the listed files and ${SUMS}.`);
  }
  const version = sums.slice(0, 16);
  if (!files.has(CONFIRM) && !files.has(SOCKET_UNIT)) {
    sys.remove(staging);
    throw new Refusal(`Version ${version} has no confirmation on the computer, so it is not installed. Nothing was changed.`);
  }
  const arch = sys.arch === "arm64" ? "arm64" : "x64";
  const tarball = [...files.keys()].find((name) => new RegExp(`^node-v[0-9.]+-linux-${arch}\\.tar\\.gz$`).test(name));
  const installed = [...CODE_FILES, ...UNIT_FILES];
  const needed = [...installed, tarball];
  if (needed.some((name) => !name || !files.has(name)))
    throw new Refusal("The checksum list does not name every file that is needed. Download the files again.");
  for (const name of needed as string[]) {
    if (sha256(take(name)) !== files.get(name))
      throw new Refusal(`${name} is not the file in the checksum list. Nothing was changed. Download the files again.`);
  }
  const inside = `${tarball!.slice(0, -".tar.gz".length)}/bin/node`;
  if (sys.run("tar", ["-xzf", join(staging, tarball!), "-C", staging, "--no-same-owner", inside]).status !== 0) {
    throw new Refusal("Node could not be unpacked. Nothing was changed. Check the free disk space and try again.");
  }
  return () => {
    sys.mkdir(LIB, 0o755);
    sys.mkdir(join(LIB, "versions"), 0o755);
    const final = join(LIB, "versions", version);
    if (!sys.stat(final)) {
      const temp = `${final}.tmp`;
      sys.remove(temp);
      sys.mkdir(temp, 0o755);
      for (const name of installed) sys.copy(join(staging, name), join(temp, name), 0o644);
      sys.copy(join(staging, inside), join(temp, "node"), 0o755);
      sys.rename(temp, final);
    }
    for (const name of installed.filter((n) => !sys.stat(join(final, n)))) {
      sys.copy(join(staging, name), join(final, `${name}.new`), 0o644);
      sys.rename(join(final, `${name}.new`), join(final, name));
    }
    sys.remove(staging);
    return version;
  };
}
