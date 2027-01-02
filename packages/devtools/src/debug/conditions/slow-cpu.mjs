import { wholeNumber } from "./value.mjs";

const work = (page) =>
  page.evaluate(() => {
    const took = Array.from({ length: 5 }, () => {
      const from = performance.now();
      let x = 0;
      for (let i = 0; i < 5_000_000; i++) x = (x + i) % 9973;
      return x < 0 ? 0 : performance.now() - from;
    });
    return Math.min(...took);
  });

export const slowCpu = {
  option: "slow-cpu",
  type: "string",
  make(value) {
    const rate = wholeNumber("slow-cpu", value, 2, 6);
    let before = 0;
    let after = 0;
    return {
      name: `slow-cpu-console-${rate}x`,
      async start({ page }) {
        before = await work(page);
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate });
        after = await work(page);
      },
      applied: () => (after < before * (1 + (rate - 1) / 2) ? `the same work took ${Math.round(after)} ms against ${Math.round(before)} ms before` : undefined),
    };
  },
};
