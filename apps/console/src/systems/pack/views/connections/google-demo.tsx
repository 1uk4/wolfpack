"use client";
import { useState, type ReactNode } from "react";
import { Select } from "../../../../shared/ui/form";
import { GoogleSetup, type GoogleSetupProps } from "./google";

type Demo = Partial<Pick<GoogleSetupProps, "client" | "hasHub" | "writes" | "save">>;

const ready = (set: boolean): GoogleSetupProps["client"] => ({
  status: "ready",
  data: set ? { set, clientId: "123456-example.apps.googleusercontent.com" } : { set },
  asOf: null,
});

const STATES: Record<string, Demo> = {
  "New project": {},
  "Saved project": { client: ready(true) },
  "No hub": { hasHub: false },
  Loading: { client: { status: "loading" } },
  "Load failed": { client: { status: "error", message: "The hub did not answer." } },
  Saving: { save: () => new Promise(() => {}) },
  "Save failed": { save: async () => ({ ok: false, error: { code: "internal" } }) },
  "Offline or read-only": { writes: false },
};

export function GoogleSetupDemo(): ReactNode {
  const [state, setState] = useState("New project");
  const [chosen, setChosen] = useState("");
  return (
    <div className="flex w-full flex-col gap-3">
      <Select
        aria-label="Google setup state"
        value={state}
        onChange={(e) => {
          setState(e.target.value);
          setChosen("");
        }}
      >
        {Object.keys(STATES).map((s) => (
          <option key={s}>{s}</option>
        ))}
      </Select>
      {chosen ? <p role="status">Ready to sign in: {chosen}</p> : null}
      <GoogleSetup
        key={state}
        wolf="example"
        client={ready(false)}
        onRetry={() => {}}
        hasHub
        writes
        save={async () => ({ ok: true })}
        onReady={(c) => setChosen(`Gmail ${c.gmail}, Calendar ${c.calendar}`)}
        backHref="#/design"
        {...STATES[state]}
      />
    </div>
  );
}
