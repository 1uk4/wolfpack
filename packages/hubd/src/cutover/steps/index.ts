import type { CutoverStep } from "../types.js";
import { packIdentity } from "./pack-identity.js";
import { packImport } from "./pack-import.js";
import { workImport } from "./work-import.js";
import { kbBackfill } from "./kb-backfill.js";
import { carryover } from "./carryover.js";
import { checklist } from "./checklist.js";
import { verifyStep } from "./verify.js";

/** Apply order. To add a step: create steps/<name>.ts exporting a CutoverStep and add one import and one line here. */
export const STEPS: CutoverStep[] = [packIdentity, packImport, workImport, kbBackfill, carryover, checklist, verifyStep];
