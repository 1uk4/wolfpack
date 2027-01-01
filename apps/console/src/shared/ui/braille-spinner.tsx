import { useEffect, useState } from "react";
import { cn } from "./cn";
import { motionEnabled } from "./motion";
import { useWindowActive } from "./window-active";

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FRAME_MS = 80;

function prefersReducedMotion(): boolean {
  return !motionEnabled();
}

/** Ten braille frames at about 80 ms; one still frame under reduced motion, and held while the window is not in use. */
export function BrailleSpinner({ label = "Working", className }: { label?: string; className?: string }) {
  const [frame, setFrame] = useState(0);
  const active = useWindowActive();
  useEffect(() => {
    if (!active || prefersReducedMotion()) return;
    const timer = setInterval(() => setFrame((f) => (f + 1) % FRAMES.length), FRAME_MS);
    return () => clearInterval(timer);
  }, [active]);
  return (
    <span role="status" data-testid="braille-spinner" aria-label={label} className={cn("inline-block w-[1ch] shrink-0 font-mono leading-none", className)}>
      <span aria-hidden="true">{FRAMES[frame]}</span>
    </span>
  );
}
