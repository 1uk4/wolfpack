/** Writes docs/architecture/cli-commands.md from the command table. Run: pnpm --filter @wolfpack/cli cli:docs */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { docsMarkdown } from "./help.js";

// dist/cli/docs.js -> repo root is four levels up
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const out = path.join(root, "docs/architecture/cli-commands.md");
fs.writeFileSync(out, docsMarkdown());
console.log(`wrote ${path.relative(root, out)}`);
