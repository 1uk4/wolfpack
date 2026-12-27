import type { ComponentProps, ReactNode } from "react";
import { ArrowDown } from "lucide-react";
import { StickToBottom, useStickToBottomContext } from "use-stick-to-bottom";
import { cn } from "./cn";

// Scroll container that starts at the bottom and follows new content while the reader is near it.
export function Conversation({ className, ...props }: ComponentProps<typeof StickToBottom>) {
  return <StickToBottom className={cn("relative flex-1 overflow-y-hidden", className)} initial="instant" resize="smooth" role="log" {...props} />;
}

export function ConversationContent({ className, ...props }: ComponentProps<typeof StickToBottom.Content>) {
  return <StickToBottom.Content className={cn("flex flex-col gap-8 p-4", className)} {...props} />;
}

export function ConversationEmptyState({
  className,
  title = "Say something to start a turn.",
  description,
  icon,
  children,
  ...props
}: ComponentProps<"div"> & { title?: string; description?: string; icon?: ReactNode }) {
  return (
    <div className={cn("flex size-full flex-col items-center justify-center gap-3 p-8 text-center", className)} {...props}>
      {children ?? (
        <>
          {icon ? <div className="text-muted-foreground">{icon}</div> : null}
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-medium">{title}</h3>
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
          </div>
        </>
      )}
    </div>
  );
}

/** Shown only while the reader is scrolled away from the bottom. */
export function ConversationScrollButton({ className }: { className?: string }) {
  const { isAtBottom, scrollToBottom } = useStickToBottomContext();
  if (isAtBottom) return null;
  return (
    <button
      type="button"
      aria-label="Scroll to latest"
      onClick={() => scrollToBottom()}
      className={cn(
        "absolute bottom-4 left-1/2 flex size-11 -translate-x-1/2 items-center justify-center rounded-full border bg-background shadow-md hover:bg-accent",
        className,
      )}
    >
      <ArrowDown className="size-4" />
    </button>
  );
}
