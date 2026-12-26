import { parseSystemMap, type SystemMap } from "../system-map.js";
import { CRAWL_MAP } from "./crawl.js";
import { KB_CURATOR_MAP } from "./kb-curator.js";
import { MEMORY_MAP } from "./memory.js";
import { SUB_AGENTS_MAP } from "./sub-agents.js";
import { TURN_ASSEMBLY_MAP } from "./turn-assembly.js";
import { VOICE_MAP } from "./voice.js";
import { WORK_ITEMS_MAP } from "./work-items.js";

/** The hand-authored core maps, validated at load. */
export const CORE_SYSTEM_MAPS: SystemMap[] = [MEMORY_MAP, KB_CURATOR_MAP, TURN_ASSEMBLY_MAP, SUB_AGENTS_MAP, WORK_ITEMS_MAP, CRAWL_MAP, VOICE_MAP].map(
  parseSystemMap,
);
