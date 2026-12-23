"use client";
// Draws a Load<T> (what `loadOf(query)` gives): loading and error states (with Retry), an "as of" line over a stored copy, and `children(data)` when
// there is data. It replaces the old LoadView of shared/app.
import type { ReactNode } from "react";
import { AsOf } from "../app/connection-banner";
import { friendlyLoadError } from "../friendly-error";
import { StateBlock } from "../ui/page";
import type { Load } from "./hooks";

export function QueryView<T>({
  load,
  loadingText,
  onRetry,
  idleText,
  inline,
  children,
}: {
  inline?: boolean;
  load: Load<T>;
  loadingText: string;
  onRetry: () => void | Promise<void>;
  idleText?: string;
  children: (data: T) => ReactNode;
}): ReactNode {
  if (load.status === "idle") return idleText ? <StateBlock kind="empty" text={idleText} /> : null;
  if (load.status === "loading") return <StateBlock kind="loading" text={loadingText} inline={inline} />;
  if (load.status === "error")
    return (
      <StateBlock
        kind="error"
        text={friendlyLoadError({ code: load.code, message: load.message }, loadingText.replace(/^Loading\s+/, "").replace(/…$/, ""))}
        onRetry={() => void onRetry()}
      />
    );
  return (
    <>
      {load.asOf ? (
        <div className="px-4 pt-2 text-xs text-neutral-500">
          <AsOf asOf={load.asOf} />
        </div>
      ) : null}
      {children(load.data)}
    </>
  );
}
