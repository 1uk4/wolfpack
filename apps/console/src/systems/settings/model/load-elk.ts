import type { ELK } from "elkjs/lib/elk-api";

let elk: Promise<ELK> | undefined;
export function loadElk(): Promise<ELK> {
  return (elk ??= import("elkjs/lib/elk.bundled.js")
    .then((m) => new m.default())
    .catch((error: unknown) => {
      elk = undefined;
      throw error;
    }));
}
