import type { Probe } from "../probe.js";
import { hubRequests } from "./hub-requests.js";
import { loopDelay } from "./loop-delay.js";

export const probes: Probe[] = [hubRequests, loopDelay];
