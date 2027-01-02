import type { Probe } from "../probe.js";

export const processUse: Probe = (emit) => {
  let last = process.cpuUsage();
  return {
    flush() {
      const { user, system } = process.cpuUsage(last);
      last = process.cpuUsage();
      const t = Date.now();
      emit({ t, kind: "sample", name: "cpu", ms: (user + system) / 1000 });
      emit({ t, kind: "sample", name: "memory.heap", bytes: process.memoryUsage().heapUsed });
    },
    stop: () => {},
  };
};
