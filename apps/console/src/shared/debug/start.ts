import type { Fact } from "./probe";
import { probes } from "./probes";

const ENDPOINT = "/__debug/records";
const PER_POST = 250;
const MAX_QUEUED = 5000;

let started = false;

export function startRecording(): void {
  if (started) return;
  started = true;
  let queue: string[] = [];
  let cost = 0;
  let dropped = 0;
  const line = (fact: Fact) => JSON.stringify({ v: 1, src: "console", ...fact });
  const emit = (fact: Fact) => {
    const from = performance.now();
    if (queue.length < MAX_QUEUED) queue.push(line(fact));
    else dropped++;
    cost += performance.now() - from;
  };
  const flush = () => {
    while (queue.length) {
      const t = Date.now();
      const batch = queue.splice(0, PER_POST);
      batch.push(line({ t, kind: "sample", name: "recorder.cost", ms: cost }));
      for (; dropped; dropped--) batch.push(line({ t, kind: "count", name: "recorder.dropped" }));
      cost = 0;
      dropped = 0;
      void fetch(ENDPOINT, { method: "POST", body: batch.join("\n"), keepalive: document.visibilityState === "hidden" }).catch(() => {});
    }
  };
  for (const probe of probes) probe(emit);
  setInterval(flush, 1000);
  window.addEventListener("pagehide", flush);
}
