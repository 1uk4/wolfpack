/**
 * One output rule for handlers (07 §2): a handler returns `{ data, human }`. Under --json stdout is exactly `data`
 * (the SDK/contract value, nothing added); otherwise it is the human text.
 */
export interface Rendered<T> {
  data: T;
  human: string;
}
export interface OutIo {
  json: boolean;
}

export function emit<T>(io: OutIo, write: (s: string) => void, r: Rendered<T>): void {
  write(io.json ? `${JSON.stringify(r.data, null, 2)}\n` : `${r.human}\n`);
}
