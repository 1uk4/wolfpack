"use client";
import { useState } from "react";
import type { UpdateState } from "@wolfpack/client/runtime";
import type { MachineUpdateInput } from "./model/machine-update";

const KEY = "wolfpack.dev.updateWaitDemo";

const state = (over: Partial<UpdateState>): UpdateState => ({
  target: "pack",
  host: "demo",
  state: "installing",
  phase: "waiting-idle",
  pendingIdle: true,
  current: "0.5.1",
  latest: "0.5.2",
  progress: null,
  lastCheck: null,
  channel: "stable",
  auto: "off",
  ...over,
});

const scenarios: Record<string, () => UpdateState> = {
  waiting: () =>
    state({
      waitingOn: [
        { wolf: "alpha", kind: "command", what: "bash", title: "Rebuild the search index and check every shard before the morning report" },
        { wolf: "beta", kind: "loop", title: "Inbox triage" },
        { wolf: "gamma", kind: "model", subagent: true },
      ],
      waitingMore: 2,
      waitingUntil: new Date(Date.now() + 25 * 60_000).toISOString(),
    }),
  old: () => state({ waitingOn: [{ wolf: "alpha", what: "Tidy the release notes" }] }),
  blocked: () => state({ state: "available", phase: undefined, pendingIdle: undefined, blocked: "stays", waitingOn: [{ wolf: "alpha" }] }),
  after: () => state({ state: "updated", phase: undefined, pendingIdle: undefined, current: "0.5.2" }),
};

function read(): Partial<MachineUpdateInput> | null {
  if (process.env.NODE_ENV === "production") return null;
  try {
    const scenario = scenarios[globalThis.localStorage?.getItem(KEY) ?? ""];
    return scenario ? { online: true, commands: ["update.run"], state: scenario(), behind: [], pending: false } : null;
  } catch {
    return null;
  }
}

export const useUpdateWaitDemo = (): Partial<MachineUpdateInput> | null => useState(read)[0];
