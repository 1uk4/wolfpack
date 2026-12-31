/** Send keys rules (work-wolfpack-qg1zv3l). Pure. */

/** Where a sender posts: the address this console reaches the hub at, keeping a path prefix such as `/hub`. */
export function sendAddress(origin: string, pathname: string): string {
  const prefix = pathname.replace(/index\.html$/, "").replace(/\/+$/, "");
  return `${origin}${prefix}/v1/send`;
}
