import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { useControllableState } from "@radix-ui/react-use-controllable-state";
import { Collapsible } from "radix-ui";
import { ChevronDown } from "lucide-react";
import { BrailleSpinner } from "./braille-spinner";
import { cn } from "./cn";
import { blurAfterPointerClick } from "./focus-hygiene";
import { MessageResponse } from "./message";
import { Shimmer } from "./shimmer";

const AUTO_CLOSE_DELAY_MS = 1000;

// ⌘T flips every block at once: a global epoch each block follows, remembered so a block that mounts later starts in
// the last global state. A click on one block changes only that block.
let epoch = 0;
let globalOpen: boolean | null = null;
const listeners = new Set<() => void>();
const subscribeEpoch = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** Open every reasoning block, or close them all when the last global state was open. */
export function toggleAllReasoning(): boolean {
  globalOpen = !(globalOpen ?? false);
  epoch++;
  listeners.forEach((fn) => fn());
  return globalOpen;
}

const ReasoningContext = createContext<{ isStreaming: boolean; isOpen: boolean } | null>(null);

function useReasoning() {
  const ctx = useContext(ReasoningContext);
  if (!ctx) throw new Error("Reasoning parts must sit inside Reasoning");
  return ctx;
}

// A collapsible "thinking" block. Collapsed by default; after a stream ends, a block that is open closes itself once,
// unless the reader toggled it by hand (a deliberate open is never tidied away) or `autoClose` is false.
export const Reasoning = memo(function Reasoning({
  className,
  isStreaming = false,
  defaultOpen = false,
  autoClose = true,
  children,
  ...props
}: Omit<ComponentProps<typeof Collapsible.Root>, "open" | "defaultOpen" | "onOpenChange"> & {
  isStreaming?: boolean;
  defaultOpen?: boolean;
  autoClose?: boolean;
}) {
  const [isOpen, setIsOpen] = useControllableState<boolean>({ defaultProp: globalOpen ?? defaultOpen });
  const manual = useRef(false);
  const everStreamed = useRef(isStreaming);
  const [closedOnce, setClosedOnce] = useState(false);
  if (isStreaming) everStreamed.current = true;

  const seenEpoch = useRef(epoch);
  const currentEpoch = useSyncExternalStore(
    subscribeEpoch,
    () => epoch,
    () => 0,
  );
  useEffect(() => {
    if (currentEpoch === seenEpoch.current) return;
    seenEpoch.current = currentEpoch;
    if (globalOpen !== null) setIsOpen(globalOpen);
  }, [currentEpoch, setIsOpen]);

  useEffect(() => {
    if (!autoClose || manual.current || !everStreamed.current || isStreaming || !isOpen || closedOnce) return;
    const closeTimer = setTimeout(() => {
      setIsOpen(false);
      setClosedOnce(true);
    }, AUTO_CLOSE_DELAY_MS);
    return () => clearTimeout(closeTimer);
  }, [autoClose, isStreaming, isOpen, setIsOpen, closedOnce]);

  const value = useMemo(() => ({ isOpen: !!isOpen, isStreaming }), [isOpen, isStreaming]);
  return (
    <ReasoningContext.Provider value={value}>
      <Collapsible.Root
        className={cn("not-prose mb-4", className)}
        open={!!isOpen}
        onOpenChange={(next) => {
          manual.current = true;
          setIsOpen(next);
        }}
        {...props}
      >
        {children}
      </Collapsible.Root>
    </ReasoningContext.Provider>
  );
});

// Streaming shows the spinner and a shimmering label; settled shows a static label.
export const ReasoningTrigger = memo(function ReasoningTrigger({
  className,
  onClick,
  label = "AGENT’S THINKING",
  streamingLabel = "Thinking…",
  ...props
}: ComponentProps<typeof Collapsible.Trigger> & {
  /** The settled label; the agent's by default. */ label?: string;
  /** The label while streaming: what the turn is doing (Writing bash…). */ streamingLabel?: string;
}) {
  const { isStreaming, isOpen } = useReasoning();
  return (
    <Collapsible.Trigger
      className={cn(
        "flex min-h-11 w-full items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground transition-colors hover:text-foreground",
        className,
      )}
      onClick={(e) => {
        // A pointer click must not leave focus here: the next Enter submits, it must not re-toggle.
        blurAfterPointerClick(e);
        onClick?.(e);
      }}
      {...props}
    >
      {isStreaming && <BrailleSpinner label="Thinking" />}
      {isStreaming ? <Shimmer duration={1}>{streamingLabel}</Shimmer> : <p>{label}</p>}
      <ChevronDown className={cn("size-4 transition-transform", isOpen ? "rotate-180" : "rotate-0")} />
    </Collapsible.Trigger>
  );
});

export const ReasoningContent = memo(function ReasoningContent({
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Collapsible.Content>, "children"> & { children: string }) {
  const { isStreaming } = useReasoning();
  return (
    <Collapsible.Content
      className={cn(
        "mt-2 text-sm text-muted-foreground outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:slide-in-from-top-2",
        className,
      )}
      {...props}
    >
      <MessageResponse running={isStreaming}>{children}</MessageResponse>
    </Collapsible.Content>
  );
});
