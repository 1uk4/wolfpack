import { at, observe, type Probe } from "../probe";

const MEASURE = "wp-debug:apply";

export const appliedEvents: Probe = (emit) =>
  observe("measure", (e) => {
    if (e.name !== MEASURE) return;
    const { type, thread, seq } = (e as PerformanceMeasure).detail as { type: string; thread: string; seq?: number };
    emit({ t: at(e), kind: "span", name: `event.${type}`, ms: e.duration, ids: { thread, ...(seq !== undefined ? { seq } : {}) } });
    performance.clearMeasures(MEASURE);
  });
