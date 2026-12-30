"use client";
import type { ReactNode } from "react";
import { demoAskIds } from "./demo";
import { ToolAskPanel } from "./tool-ask-panel";

export function ToolAskGallery(): ReactNode {
  return (
    <section aria-label="Tool calls" className="flex flex-col gap-3">
      <h2 className="text-lg font-medium">Tool calls: chat row</h2>
      {["ask-demo-short", "ask-demo-long", "ask-demo-gone"].map((id) => (
        <div key={id} className="w-full max-w-3xl rounded-xl border border-border">
          <ToolAskPanel askId={id} compact />
        </div>
      ))}
      <h2 className="text-lg font-medium">Tool calls: full view</h2>
      {demoAskIds().map((id) => (
        <div key={id} className="w-full min-w-0 rounded-xl border border-border">
          <p className="px-3.5 pt-2 font-mono text-xs text-muted-foreground">{id}</p>
          <ToolAskPanel askId={id} />
        </div>
      ))}
    </section>
  );
}
