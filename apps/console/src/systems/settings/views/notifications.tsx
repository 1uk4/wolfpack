"use client";
import type { ReactNode } from "react";
import { usePush } from "../../../shared/query/push-hooks";
import { StateBlock } from "../../../shared/ui/page";
import { SettingsGroup } from "../../../shared/ui/settings-rows";
import { SettingsRow, Toggle } from "./controls";

const LOCK_SCREEN = "The question text can show on the lock screen.";

const Note = ({ title, children }: { title: string; children: ReactNode }): ReactNode => (
  <SettingsGroup>
    <div className="px-3.5 py-3 text-sm">
      <p className="font-medium">{title}</p>
      <div className="mt-1 text-muted-foreground">{children}</div>
    </div>
  </SettingsGroup>
);

export function NotificationsSection(): ReactNode {
  const push = usePush();
  const { state } = push;
  switch (state.kind) {
    case "hidden":
      return <StateBlock kind="empty" text="Notifications are not available on this device." />;
    case "unavailable":
      return <StateBlock kind="error" text="Notifications are not available on this hub right now." onRetry={push.retry} />;
    case "loading":
      return <StateBlock kind="loading" text="Checking notifications on this device…" />;
    case "failed":
      return <StateBlock kind="error" text="Could not check notifications on this device." onRetry={push.retry} />;
    case "install":
      return (
        <Note title="Add to Home Screen first">
          <ol className="list-decimal pl-5">
            <li>Tap Share, then Add to Home Screen.</li>
            <li>Open Wolfpack from the new icon, pair it, and turn notifications on there.</li>
          </ol>
          <p className="mt-2">{LOCK_SCREEN}</p>
        </Note>
      );
    case "blocked":
      return (
        <Note title="Blocked by the browser">
          Allow notifications for this site in your browser settings (on iPhone or iPad: Settings, Notifications, Wolfpack), then come back here.
        </Note>
      );
    default:
      return (
        <div className="pb-6">
          <p className="mx-1 mb-1.5 text-xs text-muted-foreground">
            Get a notification when a wolf is waiting for your answer, even when the console is closed. {LOCK_SCREEN}
          </p>
          <SettingsGroup>
            <SettingsRow
              label="Notify this device"
              hint={state.kind === "on" ? "On" : "Off"}
              pending={push.busy}
              error={push.error ?? (state.kind === "on" && state.lastError ? `The last notification did not arrive: ${state.lastError}.` : null)}
            >
              <Toggle label="Notify this device" on={state.kind === "on"} disabled={push.busy} onChange={(next) => (next ? push.turnOn() : push.turnOff())} />
            </SettingsRow>
          </SettingsGroup>
        </div>
      );
  }
}
