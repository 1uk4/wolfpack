import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

// The static console: a second build target beside the standalone console (../next.config.ts, which keeps app/api
// and proxy.ts). `output: "export"` rejects both, so this entry is its own Next project in this folder; it imports
// ../src/shared and ../src/systems only. Build: `pnpm --filter @wolfpack/console build:static` -> static-shell/out.
// Decision 0061. Framing headers move to the host (the hub), as export cannot set headers.
// The pnpm store lives at the repo root, so Turbopack needs the repo as its root to resolve next and react.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

// The console package version, for the X-Wolfpack-Client header (src/shared/app/client-id.ts); the browser reads no package.json.
const consoleVersion = (JSON.parse(readFileSync(path.join(repoRoot, "apps/console/package.json"), "utf8")) as { version?: string }).version;

// A build id for the reload prompt: embedded in the bundle and emitted as public/build.json, which the deployed console serves.
// Fixed per process (git sha, else the process start), so every Next worker agrees.
const buildId =
  process.env.WOLFPACK_BUILD_ID ??
  (() => {
    try {
      return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
    } catch {
      return String(Date.now());
    }
  })();
process.env.WOLFPACK_BUILD_ID = buildId;
mkdirSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "public"), { recursive: true });
writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "public/build.json"), JSON.stringify({ id: buildId }));

const nextConfig: NextConfig = {
  output: "export",
  ...(process.env.WOLFPACK_EXPORT_DIR ? { distDir: process.env.WOLFPACK_EXPORT_DIR } : {}),
  // Always defined, so the bundler folds the design-catalogue flag to a constant and a product build carries no catalogue chunk.
  env: {
    NEXT_PUBLIC_BUILD_ID: buildId,
    NEXT_PUBLIC_DESIGN_CATALOGUE: process.env.NEXT_PUBLIC_DESIGN_CATALOGUE === "1" ? "1" : "0",
    NEXT_PUBLIC_PREVIEW_DEBUG: process.env.NEXT_PUBLIC_PREVIEW_DEBUG === "1" ? "1" : "0",
    ...(consoleVersion ? { NEXT_PUBLIC_CONSOLE_VERSION: consoleVersion } : {}),
  },
  images: { unoptimized: true },
  turbopack: { root: repoRoot },
};

export default nextConfig;
