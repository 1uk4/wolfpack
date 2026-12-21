#!/usr/bin/env node
/**
 * wolfpack CLI entry point. The work is in ../cli/main.ts; this file is the ONLY one that calls process.exit.
 * A checkout's stale build rebuilds itself first (core/self-rebuild.ts).
 */

import { ensureFresh } from "../core/self-rebuild.js";

ensureFresh(process.argv.slice(2));
const { main } = await import("../cli/main.js");
main(process.argv.slice(2)).then((code) => { if (code !== 0) process.exit(code); }).catch(() => process.exit(1));
