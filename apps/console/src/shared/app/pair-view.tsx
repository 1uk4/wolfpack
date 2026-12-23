"use client";
import { KeyRound } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { autoPair, type PairLink, offlineRepairMessage, pairErrorMessage, pairPrefill, repairMessage, unsavedMessage } from "./pair-flow";
import type { Runtime } from "./runtime";

const field = "min-h-11 w-full rounded-md border border-neutral-500/40 bg-transparent px-3 text-base";

/** The pair page (#/pair): a pairing code from the hub (`hubd pair --kind browser`), a name for this browser, and a button. */
export function PairView({
  runtime,
  repair,
  offlineRepair = false,
  link,
}: {
  runtime: Runtime;
  repair: boolean;
  offlineRepair?: boolean;
  /** The link the page was opened with (kept by the app across remounts). */ link?: PairLink;
}): ReactNode {
  const id = useId();
  const [code, setCode] = useState(() => (link?.code ? link.code : pairPrefill(window.location.search, window.location.hash)));
  const [label, setLabel] = useState("This browser");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const own = useRef<PairLink>({ code, tried: false, settled: false });
  const attempted = link ?? own.current;

  // A link with a valid code pairs once; `tried` lives on the app's link (or this ref), so StrictMode, re-renders and a remount never repeat it.
  useEffect(() => {
    if (attempted.tried) return;
    attempted.tried = true;
    setBusy(true);
    void autoPair(code, {
      pair: async (c) => void (await runtime.client.pair(c, label.trim() || "This browser")),
      isPaired: () => runtime.client.isPaired(),
      replaceUrl: () => window.history.replaceState(null, "", `${window.location.pathname}#/pair`),
    }).then((r) => {
      if (r.status === "paired") {
        runtime.auth.paired();
        window.location.hash = "#/";
        void runtime.refresh();
      } else if (r.status === "failed") setError(r.error);
      attempted.settled = true;
      setBusy(false);
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await runtime.client.pair(code.trim(), label.trim() || "This browser");
      if (!runtime.client.isPaired()) {
        setError(unsavedMessage());
        return;
      }
      runtime.auth.paired();
      window.location.hash = "#/";
      void runtime.refresh();
    } catch (err) {
      setError(pairErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mx-auto flex max-w-sm flex-col gap-4 p-4 pt-8" aria-labelledby={`${id}-h`}>
      <h1 id={`${id}-h`} className="flex items-center gap-2 text-lg font-semibold">
        <KeyRound aria-hidden="true" className="size-5" />
        Pair this browser
      </h1>
      {repair && (
        <p role="alert" className="rounded-md border border-amber-500/40 bg-amber-100 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          {repairMessage()}
        </p>
      )}
      {!repair && offlineRepair && (
        <p role="alert" className="rounded-md border border-amber-500/40 bg-amber-100 p-3 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          {offlineRepairMessage()}
        </p>
      )}
      <p className="text-sm text-neutral-500">Ask the hub for a browser pairing code, then enter it here.</p>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-code`} className="text-sm font-medium">
          Pairing code
        </label>
        <input
          id={`${id}-code`}
          className={field}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-label`} className="text-sm font-medium">
          Name for this browser
        </label>
        <input id={`${id}-label`} className={field} value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <button
        type="submit"
        disabled={busy || code.trim() === ""}
        className="min-h-11 rounded-md bg-neutral-900 px-4 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
      >
        {busy ? "Pairing..." : "Pair"}
      </button>
    </form>
  );
}
