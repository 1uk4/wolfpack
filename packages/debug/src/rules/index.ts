import { changedOnly } from "./changed-only.js";
import { idle } from "./idle.js";
import { longBlock } from "./long-block.js";
import { memory } from "./memory.js";
import { oneRead } from "./one-read.js";
import type { Rule } from "./rule.js";
import { view } from "./view.js";
import { waits } from "./waits.js";

export const rules: Rule[] = [oneRead, changedOnly, longBlock, idle, waits, memory, view];
