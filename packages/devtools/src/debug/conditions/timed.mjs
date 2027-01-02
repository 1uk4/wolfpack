export const timedFetch = (page, url) =>
  page.evaluate(async (url) => {
    const from = performance.now();
    await (await fetch(url, { cache: "no-store" })).arrayBuffer();
    return performance.now() - from;
  }, url);
