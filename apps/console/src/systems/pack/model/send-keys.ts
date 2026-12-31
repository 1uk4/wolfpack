import { isLoopback } from "./index";

export function sendAddress(origin: string, pathname: string): string {
  const prefix = pathname.replace(/index\.html$/, "").replace(/\/+$/, "");
  return `${origin}${prefix}/v1/send`;
}

export function onlyThisComputer(origin: string): boolean {
  return isLoopback(new URL(origin).hostname);
}
