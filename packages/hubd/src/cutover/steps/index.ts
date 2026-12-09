import type { CutoverStep } from "../types.js";
import { packIdentity } from "./pack-identity.js";
import { packImport } from "./pack-import.js";
import { workImport } from "./work-import.js";
import { kbBackfill } from "./kb-backfill.js";
import { carryover } from "./carryover.js";
import { checklist } from "./checklist.js";
import { verifyStep } from "./verify.js";

/** Apply order. pack-import runs BEFORE pack-identity: the importer creates pack.yaml only when none exists, so identity (models, owner) fills the file afterwards. Both run before the hub's first start.
 * To add a step: create steps/<name>.ts exporting a CutoverStep and add one import and one line here. */
export const STEPS: CutoverStep[] = [packImport, packIdentity, workImport, kbBackfill, carryover, checklist, verifyStep];
