export type Node = Record<string, unknown>;

const MAX_DEPTH = 64;
const MAX_NODES = 150_000;
export const MAX_PATH_BYTES = 500;
const UNPRINTABLE = /[\u007f-\u009f\u2028\u2029\p{Cf}]/gu;

export const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && !Array.isArray(value);
export const own = (node: unknown, key: string): unknown =>
  typeof node === "object" && node !== null && Object.hasOwn(node, key) ? (node as Node)[key] : undefined;
export const bytes = (text: string): number => Buffer.byteLength(text);
export function boundedCopy(value: unknown): unknown {
  let left = MAX_NODES;
  const copy = (v: unknown, depth: number): unknown => {
    if (--left < 0 || depth > MAX_DEPTH) return "(not shown: too deep or too large)";
    if (Array.isArray(v)) return v.slice(0, Math.max(left, 0)).map((item) => copy(item, depth + 1));
    if (isNode(v))
      return Object.fromEntries(
        Object.keys(v)
          .slice(0, Math.max(left, 0))
          .map((k) => [k, copy(v[k], depth + 1)]),
      );
    return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : null;
  };
  return copy(value, 0);
}

const hex = (char: string): string => char.codePointAt(0)!.toString(16);
export const join = (path: string, key: string): string =>
  `${path}/${key
    .replaceAll("~", "~0")
    .replaceAll("/", "~1")
    .replace(/[#"\\\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, (c) => `~u${hex(c)};`)}`;

const unescapeToken = (token: string): string =>
  token.replace(/~(?:u([0-9a-f]{1,6});|([01]))/g, (all, code: string | undefined, digit: string | undefined) => {
    if (digit !== undefined) return digit === "0" ? "~" : "/";
    const point = parseInt(code!, 16);
    return point <= 0x10ffff ? String.fromCodePoint(point) : all;
  });

export const tokens = (path: string): string[] => path.split("/").slice(1).map(unescapeToken);

export function lookup(root: unknown, path: string): { found: boolean; value: unknown } {
  if (path !== "" && !path.startsWith("/")) return { found: false, value: undefined };
  let value = root;
  for (const key of tokens(path)) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return { found: false, value: undefined };
    value = (value as Node)[key];
  }
  return { found: true, value };
}

export const fetchable = (path: string): boolean => bytes(path) <= MAX_PATH_BYTES;

function decodeRun(run: string): string {
  try {
    return decodeURIComponent(run);
  } catch {
    return run;
  }
}

export function refPath(ref: unknown): string | undefined {
  if (ref === "#") return "";
  if (typeof ref !== "string" || ref.length > MAX_PATH_BYTES || !fetchable(ref) || !ref.startsWith("#/")) return undefined;
  return ref
    .slice(2)
    .split("/")
    .reduce((path, token) => {
      const decoded = token.replace(/(?:%[0-9a-f]{2})+/gi, decodeRun);
      return join(path, decoded.replaceAll("~1", "/").replaceAll("~0", "~"));
    }, "");
}

export const printable = (text: string): string => text.replace(UNPRINTABLE, "").replace(/(?!\n)\p{Cc}/gu, " ");

const unit = (code: number): string => `\\u${code.toString(16).padStart(4, "0")}`;

export function pretty(value: unknown): string {
  const escapes = new Map<string, string>();
  return JSON.stringify(value, null, 2).replace(UNPRINTABLE, (c) => {
    let escaped = escapes.get(c);
    if (escaped === undefined) escapes.set(c, (escaped = c.length === 1 ? unit(c.charCodeAt(0)) : unit(c.charCodeAt(0)) + unit(c.charCodeAt(1))));
    return escaped;
  });
}
