const visibility = (page, state) =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    Object.defineProperty(document, "hidden", { value: state === "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

export const hide = (page) => visibility(page, "hidden");

export const backgroundWindow = {
  option: "background-window",
  type: "boolean",
  make() {
    const seen = [];
    return {
      name: "background-window-emulated",
      mayHideText: true,
      start: ({ page }) => hide(page),
      async replied({ page }) {
        seen.push(await page.evaluate(() => document.visibilityState));
      },
      end: ({ page }) => visibility(page, "visible"),
      applied: () => (seen.length && seen.every((state) => state === "hidden") ? undefined : "the window was not hidden when the replies ended"),
    };
  },
};
