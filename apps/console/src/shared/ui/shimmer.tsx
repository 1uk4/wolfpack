import type { CSSProperties, ElementType, ReactNode } from "react";
import { cn } from "./cn";
import { useWindowActive } from "./window-active";

/** Text with a light band sweeping across it; static under reduced motion, held while the window is not in use. */
export function Shimmer({
  children,
  className,
  duration = 2,
  as: Tag = "span",
}: {
  children: ReactNode;
  className?: string;
  duration?: number;
  as?: ElementType;
}) {
  const state = useWindowActive() ? "running" : "paused";
  const style: CSSProperties = {
    backgroundImage: "linear-gradient(90deg, transparent 35%, var(--background, #fff) 50%, transparent 65%), linear-gradient(currentColor, currentColor)",
    backgroundSize: "250% 100%, auto",
    ["--wp-shimmer-steps" as string]: Math.max(1, Math.round(duration * 15)),
    backgroundRepeat: "no-repeat, padding-box",
    WebkitBackgroundClip: "text",
    backgroundClip: "text",
    WebkitTextFillColor: "transparent",
    animation: `wp-shimmer ${duration}s linear infinite ${state}`,
  };
  return (
    <>
      <style href="wp-shimmer" precedence="default">
        {
          "@keyframes wp-shimmer{from{background-position:100% 0,0 0}to{background-position:0 0,0 0}}[data-shimmer]{animation-timing-function:steps(var(--wp-shimmer-steps))!important}@media (prefers-reduced-motion:reduce){html:not([data-motion=on]) [data-shimmer]{animation:none!important;-webkit-text-fill-color:currentColor!important}}html[data-motion=off] [data-shimmer]{animation:none!important;-webkit-text-fill-color:currentColor!important}"
        }
      </style>
      <Tag data-shimmer="" className={cn("inline-block text-muted-foreground", className)} style={style}>
        {children}
      </Tag>
    </>
  );
}
