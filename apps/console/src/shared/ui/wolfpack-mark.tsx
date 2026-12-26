import type { CSSProperties, ReactNode } from "react";
import { WOLF_HEAD_PATH } from "../../systems/graph/views/canvas/wolf-head-path";

/** The wolf head, filled with currentColor so it follows the theme. Sizing is the caller's job. */
export function WolfpackMark({
  className = "",
  style,
  "data-testid": testId,
}: {
  className?: string;
  style?: CSSProperties;
  "data-testid"?: string;
}): ReactNode {
  return (
    <svg data-testid={testId} style={style} viewBox="0 0 64 64" className={className} fill="currentColor" fillRule="evenodd" aria-hidden="true">
      <path d={WOLF_HEAD_PATH} />
    </svg>
  );
}
