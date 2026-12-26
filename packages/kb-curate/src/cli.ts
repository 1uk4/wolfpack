#!/usr/bin/env node
/** wolfpack-kb bin: thin wrapper over main() in cli-main.ts (signal handling and exit code only). */
import { main, releaseActiveLock } from "./cli-main.js";

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    releaseActiveLock();
    process.exit(130);
  });
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
