import { at, observe, type Probe } from "../probe";

export const longTasks: Probe = (emit) => observe("longtask", (e) => emit({ t: at(e), kind: "span", name: "long-task", ms: e.duration }));
