// Run at the end of `pnpm build`: records what this dist was built from (see src/core/self-rebuild.ts).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeStamp } from "../dist/core/self-rebuild.js";

writeStamp(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
