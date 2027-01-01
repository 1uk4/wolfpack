import { useId, type CSSProperties, type ReactNode } from "react";
import { WOLF_HEAD_PATH } from "../../systems/graph/views/canvas/wolf-head-path";
import { cn } from "./cn";
import { useHeldAnimation } from "./window-active";

const CSS =
  "@keyframes wp-sweep{from{transform:translateX(-30px)}to{transform:translateX(90px)}}" +
  "@keyframes wp-textshim{from{background-position:120% 0}to{background-position:-20% 0}}" +
  "[data-ws-sweep]{animation:wp-sweep var(--motion-sweep) ease-in-out infinite}" +
  "[data-ws-text]{background:linear-gradient(100deg,currentColor 40%,var(--foreground) 50%,currentColor 60%) 0 0/250% 100%;-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;animation:wp-textshim var(--motion-sweep) steps(27) infinite}" +
  "@media (prefers-reduced-motion:reduce){html:not([data-motion=on]) [data-ws-sweep]{animation:none;transform:translateX(24px)}html:not([data-motion=on]) [data-ws-text]{animation:none;-webkit-text-fill-color:currentColor}}" +
  "html[data-motion=off] [data-ws-sweep]{animation:none;transform:translateX(24px)}html[data-motion=off] [data-ws-text]{animation:none;-webkit-text-fill-color:currentColor}";

export type WorkingShimmerSize = "inline" | "avatar" | "large";
const PX: Record<WorkingShimmerSize, number> = { inline: 13, avatar: 44, large: 64 };

const BOT = (
  <>
    <path d="M12 8V4H8M2 14h2M20 14h2M15 13v2M9 13v2" />
    <rect width="16" height="12" x="4" y="8" rx="2" />
  </>
);
const STROKE = { fill: "none", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/**
 * The wolf mark with a light band sweeping across it while the wolf works (idle: solid, dimmed).
 * Avatar and large sizes sit the mark at 60% of a tinted disc; inline is the bare mark beside text.
 * `icon="bot"` draws a helper's bot instead of the wolf. `label` adds the "working…" text, shimmering with it. The sweep holds still while the window is not in use.
 */
export function WorkingShimmer({
  color,
  size = "avatar",
  working = true,
  label,
  className,
  icon = "wolf",
}: {
  color: string;
  size?: WorkingShimmerSize;
  working?: boolean;
  label?: string;
  className?: string;
  icon?: "wolf" | "bot";
}): ReactNode {
  const id = `ws-${useId().replace(/:/g, "")}`;
  const px = PX[size];
  const held = useHeldAnimation();
  const mark = size === "inline" ? px : Math.round(px * 0.6);
  const sweep = <path data-ws-sweep="" d="M-10 0H8L-4 64H-22Z" style={{ fill: "var(--foreground)", ...held }} opacity="0.9" />;
  const bot = (
    <svg width={mark} height={mark} viewBox="0 0 24 24" aria-hidden="true" className="block">
      <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <g {...STROKE} stroke="white">
          {BOT}
        </g>
      </mask>
      <g {...STROKE} stroke="currentColor" opacity={working ? 0.6 : undefined}>
        {BOT}
      </g>
      {working ? (
        <g mask={`url(#${id})`}>
          <g transform="scale(0.375)">{sweep}</g>
        </g>
      ) : null}
    </svg>
  );
  const wolf = (
    <svg width={mark} height={mark} viewBox="0 0 64 64" fill="currentColor" aria-hidden="true" className="block">
      <defs>
        <clipPath id={id}>
          <path d={WOLF_HEAD_PATH} clipRule="evenodd" />
        </clipPath>
      </defs>
      <path d={WOLF_HEAD_PATH} fillRule="evenodd" opacity={working ? 0.6 : undefined} />
      {working ? <g clipPath={`url(#${id})`}>{sweep}</g> : null}
    </svg>
  );
  const svg = icon === "bot" ? bot : wolf;
  const disc: CSSProperties = {
    width: px,
    height: px,
    background: `color-mix(in srgb, ${color} 16%, var(--background))`,
    border: `1px solid color-mix(in srgb, ${color} 40%, transparent)`,
  };
  return (
    <span className={cn("inline-flex items-center gap-2", className)} style={{ color }} data-working={working ? "" : undefined}>
      <style href="wp-working-shimmer" precedence="default">
        {CSS}
      </style>
      {size === "inline" ? (
        svg
      ) : (
        <span className="grid shrink-0 place-items-center rounded-full" style={disc}>
          {svg}
        </span>
      )}
      {label ? (
        <span className="text-[13px] text-muted-foreground" style={held} {...(working ? { "data-ws-text": "" } : {})}>
          {label}
        </span>
      ) : null}
    </span>
  );
}
