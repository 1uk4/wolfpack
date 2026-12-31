/** Send keys rules (work-wolfpack-qg1zv3l). Pure. */
import { isLoopback } from "./index";

/** Where a sender posts: the address this console reaches the hub at, keeping a path prefix such as `/hub`. */
export function sendAddress(origin: string, pathname: string): string {
  const prefix = pathname.replace(/index\.html$/, "").replace(/\/+$/, "");
  return `${origin}${prefix}/v1/send`;
}

export function onlyThisComputer(origin: string): boolean {
  return isLoopback(new URL(origin).hostname);
}
