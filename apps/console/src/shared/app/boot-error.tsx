"use client";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { RotateCw } from "lucide-react";

/** What the shell shows when it cannot start or a view crashes: the message and a Retry button, never a page stuck on "Loading.". */
export function BootError({ error, onRetry }: { error: unknown; onRetry: () => void }): ReactNode {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <section role="alert" className="flex flex-col items-start gap-3 p-6">
      <h1 className="text-lg font-medium">Wolfpack Console could not start</h1>
      <p className="text-sm text-neutral-500 break-words">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex min-h-11 min-w-11 items-center gap-2 rounded-md border border-neutral-300 px-4 text-sm dark:border-neutral-700"
      >
        <RotateCw className="size-4" aria-hidden="true" />
        Retry
      </button>
    </section>
  );
}

/** Catches a render error under the shell and shows BootError; Retry remounts the children. */
export class BootBoundary extends Component<{ children: ReactNode }, { error: unknown; attempt: number }> {
  override state = { error: undefined as unknown, attempt: 0 };
  static getDerivedStateFromError(error: unknown) {
    return { error: error ?? new Error("unknown error") };
  }
  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error("console crashed", error, info.componentStack);
  }
  override render(): ReactNode {
    if (this.state.error !== undefined) {
      return <BootError error={this.state.error} onRetry={() => this.setState((s) => ({ error: undefined, attempt: s.attempt + 1 }))} />;
    }
    return (
      <div key={this.state.attempt} className="contents">
        {this.props.children}
      </div>
    );
  }
}
