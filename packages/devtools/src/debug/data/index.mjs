import { archivedWork } from "./archive.mjs";
import { graphNodes } from "./graph-nodes.mjs";
import { kbEntries } from "./kb-entries.mjs";
import { subagents } from "./subagents.mjs";
import { threadEntries } from "./thread-entries.mjs";
import { usageRows } from "./usage-ledger.mjs";

// Built in this order: the usage ledger last, because every turn before it adds rows.
export const kinds = [kbEntries, archivedWork, threadEntries, subagents, usageRows, graphNodes];
