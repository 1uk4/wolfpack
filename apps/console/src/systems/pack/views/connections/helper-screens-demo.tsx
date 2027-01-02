"use client";
import { useMemo, useState, type ReactNode } from "react";
import { Select } from "../../../../shared/ui/form";
import { ConnectionsStandIn } from "../../hooks";
import { helperDemo } from "../../model/helper-demo";
import { Connections } from "./connections";

const STATES = {
  "Locked helper": "helper",
  "First use of the helper": "helper-new",
  "The helper has changed": "helper-changed",
  "The hub names no helper": "helper-unnamed",
  "The helper has a new key": "helper-new-key",
  "A new setup waits": "helper-pending",
};
const none = async () => ({ set: false as const });

export function HelperScreensDemo(): ReactNode {
  const [state, setState] = useState<keyof typeof STATES>("Locked helper");
  const value = useMemo(
    () => ({
      api: helperDemo(STATES[state], `demo:catalogue ${state}:`),
      googleClient: { get: none, save: none, remove: none },
      scope: `catalogue ${state}`,
      offline: false,
    }),
    [state],
  );
  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <Select aria-label="Locked helper state" value={state} onChange={(e) => setState(e.target.value as keyof typeof STATES)}>
        {Object.keys(STATES).map((s) => (
          <option key={s}>{s}</option>
        ))}
      </Select>
      <ConnectionsStandIn value={value}>
        <Connections key={state} wolf="example" embedded />
      </ConnectionsStandIn>
    </div>
  );
}
