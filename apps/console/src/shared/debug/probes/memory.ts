import type { Probe } from "../probe";

export const memory: Probe = (emit) => {
  setInterval(() => {
    const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    if (heap) emit({ t: Date.now(), kind: "sample", name: "memory.heap", bytes: heap.usedJSHeapSize });
  }, 1000);
};
