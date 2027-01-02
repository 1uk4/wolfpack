import type { Probe } from "../probe";
import { appliedEvents } from "./applied-events";
import { longTasks } from "./long-tasks";
import { memory } from "./memory";
import { requests } from "./requests";

export const probes: Probe[] = [requests, longTasks, appliedEvents, memory];
