/** Open/closed state of the phone More sheet. Pure, so the close rules are testable without a browser. */
export type MoreEvent = "toggle" | "escape" | "outside" | "navigate" | "choose";

export function nextMoreOpen(open: boolean, event: MoreEvent): boolean {
  return event === "toggle" ? !open : false;
}
