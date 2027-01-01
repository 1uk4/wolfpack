import { join } from "node:path";
import type { ConnectionsFolder } from "../folder.js";

export const testFolder = (parent: string): ConnectionsFolder => ({ path: join(parent, "connections"), keepHere() {}, assertKeptHere() {} });
