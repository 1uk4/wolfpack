import type { DebugRecord } from "@wolfpack/debug";
import type { Fact, Probe } from "./probe.js";
import { probes as all } from "./probes/index.js";

const MAX_QUEUED = 5000;

export function startRecording({ src, write, probes = all }: { src: DebugRecord["src"]; write: (batch: DebugRecord[]) => void; probes?: Probe[] }): () => void {
  let queue: DebugRecord[] = [];
  let cost = 0;
  let dropped = 0;
  const emit = (fact: Fact) => {
    const from = performance.now();
    if (queue.length < MAX_QUEUED) queue.push({ v: 1, src, ...fact });
    else dropped++;
    cost += performance.now() - from;
  };
  const running = probes.map((probe) => probe(emit));
  const flush = () => {
    const sampling = performance.now();
    for (const probe of running) probe.flush?.();
    cost += performance.now() - sampling;
    if (!queue.length) return;
    const t = Date.now();
    const batch = queue;
    queue = [];
    batch.push({ v: 1, src, t, kind: "sample", name: "recorder.cost", ms: cost });
    for (; dropped; dropped--) batch.push({ v: 1, src, t, kind: "count", name: "recorder.dropped" });
    const from = performance.now();
    write(batch);
    cost = performance.now() - from;
  };
  const timer = setInterval(flush, 1000);
  timer.unref();
  return () => {
    clearInterval(timer);
    flush();
    for (const probe of running) probe.stop();
  };
}
