"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { useRuntime } from "../app/app";
import { useServiceMutation, useServiceQuery } from "./hooks";
import { pushBrowser, pushDemo } from "./push-browser";
import { keys, mutations, pushState, queries, resync, type PushBrowser, type PushState, type PushStatus } from "./push-service";
import { refusalText } from "../app/refusal";

export function usePushStatus() {
  return useServiceQuery(queries.status(useRuntime().client.api));
}

export function usePushCalls() {
  const api = useRuntime().client.api;
  const client = useQueryClient();
  return useMemo(
    () => ({
      active: () => api.push.active(),
      resync: (browser: PushBrowser, status: PushStatus) => resync(api, browser, status),
      reread: () => Promise.all([keys.status(), keys.device()].map((queryKey) => client.invalidateQueries({ queryKey }))),
    }),
    [api, client],
  );
}

export interface Push {
  state: PushState;
  busy: boolean;
  error: string | null;
  turnOn: () => void;
  turnOff: () => void;
  retry: () => void;
}

export function usePush(): Push {
  const api = useRuntime().client.api;
  const browser = useMemo(() => pushBrowser(), []);
  const status = usePushStatus();
  const device = useServiceQuery(browser.supported && !browser.desktop ? queries.device(browser) : null);
  const on = useServiceMutation(mutations.turnOn(api, browser));
  const off = useServiceMutation(mutations.turnOff(api, browser));

  const refused = status.error?.code === "not_configured" ? "unavailable" : "failed";
  const hub: PushStatus | "none" | "unavailable" | "loading" | "failed" = status.error
    ? status.error.status === 404 || status.error.code === "not_found"
      ? "none"
      : refused
    : (status.data ?? "loading");
  const state = pushDemo() ?? pushState({ browser, hub, device: device.error ? "failed" : (device.data ?? "loading") });
  const failure = on.error ?? off.error;
  return {
    state,
    busy: on.busy || off.busy,
    error: failure ? refusalText(failure) : null,
    turnOn: () => {
      if (!status.data) return;
      off.reset();
      const permission = browser.requestPermission();
      void on.run({ permission, publicKey: status.data.publicKey });
    },
    turnOff: () => {
      on.reset();
      void off.run();
    },
    retry: () => {
      void status.refresh();
      if (browser.supported) void device.refresh();
    },
  };
}
export type { PushState };
