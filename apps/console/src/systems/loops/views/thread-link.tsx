"use client";
// "Open thread" for a run: checks the thread still exists when clicked; a 404 (it was deleted) turns the link into muted "thread removed".
import { useState, type ReactNode } from "react";
import { useOpenThread } from "../../../shared/chat-bar/bar-open";
import { openRunInChat } from "../../../shared/chat-bar/run/run-open";
import { Button } from "../../../shared/ui/button";
import { useThreadRemoved } from "../hooks";

export function OpenThreadLink({ threadId, className }: { threadId: string; className?: string }): ReactNode {
  const open = useOpenThread();
  const removedCheck = useThreadRemoved();
  const [removed, setRemoved] = useState(false);
  if (removed) return <span className="shrink-0 text-xs text-muted-foreground">thread removed</span>;
  return (
    <Button
      variant="ghost"
      size="sm"
      {...(className ? { className } : {})}
      onClick={() =>
        void removedCheck(threadId).then((gone) => {
          if (gone) setRemoved(true);
          else {
            openRunInChat(threadId);
            open(threadId);
          }
        })
      }
    >
      Open thread
    </Button>
  );
}
