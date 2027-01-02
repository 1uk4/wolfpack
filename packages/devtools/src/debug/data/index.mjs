import { graphNodes } from "./graph-nodes.mjs";
import { history } from "./history.mjs";
import { hubUsage } from "./hub-usage.mjs";
import { kbEntries } from "./kb-entries.mjs";
import { usageRows } from "./usage-ledger.mjs";
import { workItems } from "./work-items.mjs";

export const kinds = [history, usageRows, kbEntries, workItems, hubUsage, graphNodes];
