// Dev-only: localStorage "wolfpack.dev.sidebarDemo" = 1 adds made-up wolves showing each row state. Inert in production builds.
import type { AnyThreadSummary } from "@wolfpack/protocol";
import type { FrameWolf } from "../frame-data";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const thread = (id: string, wolf: string, title: string, more: object = {}): AnyThreadSummary =>
  ({ id: `demo-${id}`, wolf, kind: "feature", title, status: "idle", ...more }) as AnyThreadSummary;

function build() {
  return {
    wolves: [
      { name: "demo-busy", online: true },
      { name: "demo-away", online: false, lastSeenAt: ago(42) },
      { name: "demo-updating", online: false, update: { state: "installing", lastCheck: ago(1) } },
    ] as FrameWolf[],
    threads: [
      thread("needs", "demo-busy", "Waits for you", { status: "needs-you" }),
      thread("work", "demo-busy", "Working", { status: "busy", turnStartedAt: ago(12) }),
      thread("quiet", "demo-busy", "Quiet", { status: "busy", turnStartedAt: ago(30), quietSince: ago(10) }),
      thread("compact", "demo-busy", "Compacting", { status: "busy", compactingSince: ago(2) }),
      thread("error", "demo-busy", "Stopped", { erroredAt: ago(5) }),
      thread("idle", "demo-busy", "Idle"),
      thread("helper", "demo-busy", "Failed helper", { kind: "subagent", parentThreadId: "demo-work", state: "failed", finishedAt: ago(3) }),
      thread("away", "demo-away", "Was busy when the link dropped", { status: "busy" }),
    ],
    needsSince: new Map([["demo-needs", ago(4)]]),
  };
}

let demo: ReturnType<typeof build> | undefined;
const none: ReturnType<typeof build> = { wolves: [], threads: [], needsSince: new Map() };

export function stateDemo(): ReturnType<typeof build> {
  if (process.env.NODE_ENV === "production") return none;
  try {
    return globalThis.localStorage?.getItem("wolfpack.dev.sidebarDemo") === "1" ? (demo ??= build()) : none;
  } catch {
    return none;
  }
}
