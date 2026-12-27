import { expect, it } from "vitest";
import { createLoadSampler } from "./machine-load.js";

it("measures this machine and this test process's tree with the real ps, statfs and os counters", async () => {
  const s = await createLoadSampler().sample([{ name: "self", pid: process.pid }]);
  expect(s.machine?.cores).toBeGreaterThan(0);
  expect(s.machine?.memTotalMb).toBeGreaterThan(0);
  expect(s.machine?.diskTotalGb).toBeGreaterThan(0);
  expect(s.wolves.get("self")?.rssMb).toBeGreaterThan(0);
});
