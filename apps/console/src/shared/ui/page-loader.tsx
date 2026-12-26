import type { ReactNode } from "react";
import { WOLF_HEAD_PATH } from "../../systems/graph/views/canvas/wolf-head-path";
import { cn } from "./cn";

const CSS =
  "@keyframes wp-dw-s{0%{stroke-dashoffset:1;opacity:1}55%{stroke-dashoffset:0;opacity:1}85%{opacity:1}100%{stroke-dashoffset:0;opacity:0}}" +
  "@keyframes wp-dw-f{0%,50%{opacity:0}70%{opacity:1}88%{opacity:1}100%{opacity:0}}" +
  "[data-dw-s]{stroke-dasharray:1;animation:wp-dw-s var(--motion-loader) ease-in-out infinite}[data-dw-f]{animation:wp-dw-f var(--motion-loader) ease-in-out infinite}" +
  "@media (prefers-reduced-motion:reduce){html:not([data-motion=on]) [data-dw-s]{animation:none;stroke-dashoffset:0;opacity:0}html:not([data-motion=on]) [data-dw-f]{animation:none;opacity:1}}" +
  "html[data-motion=off] [data-dw-s]{animation:none;stroke-dashoffset:0;opacity:0}html[data-motion=off] [data-dw-f]{animation:none;opacity:1}";

/** The wolf logo traces its outline, then fills, looping. Static assembled logo with Motion off. `inline` is the 24px version for panels. */
export function PageLoader({
  label = "Loading",
  caption,
  inline = false,
  className,
}: {
  label?: string;
  caption?: string;
  inline?: boolean;
  className?: string;
}): ReactNode {
  const px = inline ? 24 : 72;
  return (
    <div
      role="status"
      aria-label={label}
      className={cn(
        inline ? "inline-flex items-center gap-2 text-muted-foreground" : "flex flex-col items-center justify-center gap-3 py-10 text-muted-foreground",
        className,
      )}
    >
      <style href="wp-page-loader" precedence="default">
        {CSS}
      </style>
      <svg width={px} height={px} viewBox="0 0 64 64" className="block overflow-visible text-primary" aria-hidden="true">
        <path data-dw-f="" fill="currentColor" fillRule="evenodd" d={WOLF_HEAD_PATH} />
        <path data-dw-s="" pathLength={1} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" d={WOLF_HEAD_PATH} />
      </svg>
      {caption ? <span className="text-[13px]">{caption}</span> : null}
    </div>
  );
}
