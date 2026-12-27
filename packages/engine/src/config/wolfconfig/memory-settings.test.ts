/** resolveMemorySettings: an existing wolf.yaml keeps today's numbers; the new keys default as design 08 §5 says. */
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { resolveMemorySettings } from "./memory-settings.js";

const OLD_WOLF_YAML = `name: old
extensions: [memory]
memory:
  workLog: fold
  consolidation:
    threshold: 500
    trigger: manual
`;

describe("resolveMemorySettings", () => {
  it("gives an old wolf.yaml exactly today's numbers and the new keys their defaults", () => {
    const r = resolveMemorySettings(parse(OLD_WOLF_YAML));
    expect([r.threshold.value, r.poolTarget.value, r.trigger.value, r.interval.value, r.maxTopics.value]).toEqual([500, 10000, "manual", "4h", 40]);
    expect(r.threshold.source).toBe("wolf.yaml");
    expect(r.poolTarget.source).toBe("default");
    expect(r.recordMode).toEqual({ value: "fold", default: "append", source: "wolf.yaml" });
    expect([r.observe.value, r.promoteAuto.value, r.extractOnThreadEnd.value]).toEqual([true, false, false]);
  });

  it("an empty wolf.yaml is hybrid / 20000 / 10000 / 4h / 40 with record append", () => {
    const r = resolveMemorySettings({});
    expect([r.trigger.value, r.threshold.value, r.poolTarget.value, r.interval.value, r.maxTopics.value, r.recordMode.value]).toEqual([
      "hybrid",
      20000,
      10000,
      "4h",
      40,
      "append",
    ]);
  });

  it("record.mode wins over workLog", () => {
    expect(resolveMemorySettings({ memory: { workLog: "fold", record: { mode: "append" } } }).recordMode.value).toBe("append");
  });
});
