#!/usr/bin/env node
/**
 * wolfpack CLI entry point. The work is in ../cli/main.ts; this file is the ONLY one that calls process.exit.
 */

import { main } from "../cli/main.js";

main(process.argv.slice(2)).then((code) => { if (code !== 0) process.exit(code); }).catch(() => process.exit(1));
