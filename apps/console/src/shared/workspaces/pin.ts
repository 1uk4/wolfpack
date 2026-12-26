/** The composer badge for a pinned change: `path:start-end (+a −r)`; a pin with no counts (base view) is just `path:start-end`. `text` is what goes into the message. */
export interface PinInput {
  path: string;
  startLine: number;
  endLine: number;
  added?: number;
  removed?: number;
}
export interface PinBadge extends PinInput {
  label: string;
  text: string;
}

export function pinBadge(p: PinInput): PinBadge {
  const range = p.endLine > p.startLine ? `${p.startLine}-${p.endLine}` : `${p.startLine}`;
  const text = `${p.path}:${range}`;
  const counts = p.added !== undefined && p.removed !== undefined ? ` (+${p.added} −${p.removed})` : "";
  return { ...p, text, label: `${text}${counts}` };
}
