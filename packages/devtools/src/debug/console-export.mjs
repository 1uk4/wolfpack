import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { codeAt } from "../preview/runtime-preview-debug.mjs";

const OUT = "apps/console/static-shell/out-debug";

const CODE = [
  "apps/console",
  ...["agents", "client", "debug", "kb-core", "protocol", "usage", "work"].map((name) => `packages/${name}`),
  "package.json",
  "pnpm-lock.yaml",
];

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });

function fingerprint(root) {
  const hash = createHash("sha256");
  for (const file of git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...CODE).split("\0")) {
    const full = path.join(root, file);
    if (file && fs.existsSync(full)) hash.update(`${file}\0`).update(fs.readFileSync(full)).update("\0");
  }
  return hash.digest("hex");
}

function nextBuild({ root, recording, out }) {
  const run = (cmd, args, env) => execFileSync(cmd, args, { cwd: root, stdio: "inherit", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", ...env } });
  run(process.execPath, ["scripts/turbo.mjs", "run", "build", "--filter=@wolfpack/console^..."]);
  run("pnpm", ["--filter", "@wolfpack/console", "exec", "next", "build", "static-shell"], {
    NEXT_PUBLIC_PREVIEW_DEBUG: recording ? "1" : "0",
    WOLFPACK_EXPORT_DIR: path.basename(out),
  });
}

export async function ensureExport({ root, recording, save, build = nextBuild }) {
  const home = path.join(root, "node_modules/.cache/wolfpack-debug-console", recording ? "recording" : "plain");
  const dir = path.join(home, "site");
  const stampFile = path.join(home, "stamp.json");
  const code = fingerprint(root);
  const answer = ({ commit, dirty }, reused) => ({
    dir,
    ...codeAt(root, save),
    consoleExportCommit: commit,
    consoleExportDirty: dirty,
    build: "static-export",
    reused,
  });
  try {
    const stamp = JSON.parse(fs.readFileSync(stampFile, "utf8"));
    if (stamp.code === code) return answer(stamp, true);
  } catch {}
  const stamp = { code, commit: git(root, "rev-parse", "--short=12", "HEAD").trim(), dirty: git(root, "status", "--porcelain", "--", ...CODE) !== "" };
  fs.rmSync(home, { recursive: true, force: true });
  const out = path.join(root, OUT);
  fs.rmSync(out, { recursive: true, force: true });
  try {
    await build({ root, recording, out });
    fs.cpSync(out, dir, { recursive: true });
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
  fs.writeFileSync(stampFile, JSON.stringify(stamp));
  return answer(stamp, false);
}
