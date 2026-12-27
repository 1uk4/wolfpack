"use client";
// Mounts the presence beat while the browser is paired (F17-5). Shell level: no system owns it, so it runs whichever systems are off.
import { useEffect } from "react";
import type { ReactNode } from "react";
import { browserPresenceEnv, browserPresenceStorage, consoleId, startPresence } from "../shell/presence";
import { consoleClientId } from "./client-id";
import { useRuntime } from "./app";

export function ConsolePresence(): ReactNode {
  const rt = useRuntime();
  useEffect(() => {
    const id = consoleId(browserPresenceStorage());
    const version = consoleClientId().split("/")[1];
    return startPresence({
      env: browserPresenceEnv(),
      id,
      machine: "browser",
      version,
      send: (cid, body) => rt.client.api.presence.setConsole({ path: { id: cid }, body }),
    });
  }, [rt]);
  return null;
}
