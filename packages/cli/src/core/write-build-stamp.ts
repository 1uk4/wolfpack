import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeStamp } from "./self-rebuild.js";

writeStamp(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));
