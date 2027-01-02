import type { Probe } from "../probe.js";
import { hubRequests } from "./hub-requests.js";
import { loopDelay } from "./loop-delay.js";
import { processUse } from "./process-use.js";
import { wolfTurns } from "./wolf.js";

export const probes: Probe[] = [hubRequests, loopDelay];
export const wolfProbes: Probe[] = [wolfTurns, loopDelay, processUse];
