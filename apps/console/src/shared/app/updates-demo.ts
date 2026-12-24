/**
 * Dev-only aid for checking the update notice: localStorage "wolfpack.dev.updatesDemo" = 1 swaps the updates view for a fixture (console and hubd
 * on hub 0.5.1 -> 0.5.2, wolfd on mac failed, workerd on mac offline) and makes the reload prompt see a differing build id. Nothing is sent to
 * the hub. Inert in production builds (`next dev` counts as dev: NODE_ENV is "development").
 */
import type { UpdatesView } from "../sdk";

export const UPDATES_DEMO_KEY = "wolfpack.dev.updatesDemo";

export function updatesDemoOn(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  try {
    return globalThis.localStorage?.getItem(UPDATES_DEMO_KEY) === "1";
  } catch {
    return false;
  }
}

const row = (name: string, machine: string | null, o: Partial<UpdatesView["components"][number]>): UpdatesView["components"][number] => ({
  name,
  machine,
  channel: "stable",
  current: "0.5.1",
  available: "0.5.2",
  notesUrl: null,
  state: null,
  online: true,
  commands: ["update.run"],
  ...o,
});

export const UPDATES_DEMO: UpdatesView = {
  channel: "stable",
  checkedAt: null,
  outdated: true,
  components: [row("console", null, {}), row("hubd", null, {}), row("wolfd", "mac-1uk4", { state: "failed" }), row("workerd", "mac-1uk4", { online: false })],
} as UpdatesView;
