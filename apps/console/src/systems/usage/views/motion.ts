"use client";
import { useEffect, useState } from "react";
import { motionEnabled } from "../../../shared/ui/motion-flag";

export function useCountUp(to: number): number {
  const [shown, setShown] = useState<{ to: number; v: number } | null>(null);
  useEffect(() => {
    if (!motionEnabled()) return;
    let frame = 0;
    let start: number | undefined;
    const step = (t: number) => {
      start ??= t;
      const k = Math.min(1, (t - start) / 800);
      setShown({ to, v: to * (1 - (1 - k) ** 3) });
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [to]);
  return shown?.to === to && motionEnabled() ? shown.v : to;
}
