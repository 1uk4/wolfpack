import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

// The static console: a second build target beside the standalone console (../next.config.ts, which keeps app/api
// and proxy.ts). `output: "export"` rejects both, so this entry is its own Next project in this folder; it imports
// ../src/shared and ../src/systems only. Build: `pnpm --filter @wolfpack/console build:static` -> static-shell/out.
// Decision 0061. Framing headers move to the host (the hub), as export cannot set headers.
// The pnpm store lives at the repo root, so Turbopack needs the repo as its root to resolve next and react.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const nextConfig: NextConfig = {
	output: "export",
	images: { unoptimized: true },
	turbopack: { root: repoRoot },
};

export default nextConfig;
