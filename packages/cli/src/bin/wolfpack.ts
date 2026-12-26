#!/usr/bin/env node
/**
 * wolfpack CLI entry point. The work is in ../cli/main.ts; this file is the ONLY one that calls process.exit.
 * A checkout's stale build rebuilds itself first (core/self-rebuild.ts); when it did, the rebuilt CLI already ran.
 */

import { ensureFresh } from "../core/self-rebuild.js";

const rebuilt = ensureFresh({ argv: process.argv.slice(2) });
if (rebuilt) process.exit(rebuilt.exit);
const { main } = await import("../cli/main.js");
main(process.argv.slice(2))
  .then((code) => {
    if (code !== 0) process.exit(code);
  })
  .catch(() => process.exit(1));
