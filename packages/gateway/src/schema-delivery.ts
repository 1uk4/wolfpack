import { definitionHash } from "./definition-hash.js";
import type { Delivery } from "./schema-outline.js";
import { boundedCopy, fetchable, isNode, join, lookup, MAX_PATH_BYTES, own, refPath, tokens, type Node } from "./schema-tree.js";
export interface DeliveredParts {
  full: ReadonlySet<string>;
  outlined: ReadonlySet<string>;
  pages: ReadonlyMap<string, { pages: number; seen: ReadonlySet<number> }>;
}

export interface DeliveryRecord {
  add(connection: string, tool: string, definition: unknown, delivery: Delivery): void;
  delivered(connection: string, tool: string, definition: unknown): DeliveredParts | undefined;
}

export type DeliveryCheck = { ok: true } | { ok: false; paths: string[]; message: string };

const MAX_PATHS = 20_000;
const MAX_STEPS = 20_000;
const MAX_WORK = 1_000_000;
const MAX_REF_DEPTH = 500;
const MAX_ASKED = 20;
const OWN_WALK = new Set(["properties", "items", "prefixItems", "additionalProperties", "anyOf", "oneOf", "allOf", "$defs", "definitions"]);

function hashOf(definition: unknown): string | undefined {
  try {
    return definitionHash(definition);
  } catch {
    return undefined;
  }
}

export function createDeliveryRecord({ maxTools = 200 } = {}): DeliveryRecord {
  type Stored = { hash: string; full: Set<string>; outlined: Set<string>; pages: Map<string, { pages: number; seen: Set<number> }> };
  const tools = new Map<string, Stored>();
  const keyOf = (connection: string, tool: string) => JSON.stringify([connection, tool]);
  const put = (set: Set<string>, paths: string[]) => {
    for (const path of paths) if (set.size < MAX_PATHS) set.add(path);
  };
  return {
    add(connection, tool, definition, delivery) {
      const hash = hashOf(definition);
      if (hash === undefined) return;
      const key = keyOf(connection, tool);
      const old = tools.get(key);
      const stored = old?.hash === hash ? old : { hash, full: new Set<string>(), outlined: new Set<string>(), pages: new Map() };
      tools.delete(key);
      tools.set(key, stored);
      if (tools.size > maxTools) tools.delete(tools.keys().next().value!);
      put(stored.full, delivery.full);
      put(stored.outlined, delivery.outlined);
      const { page } = delivery;
      if (!page) return;
      const known = stored.pages.get(page.path);
      const state = known?.pages === page.pages ? known : { pages: page.pages, seen: new Set<number>() };
      state.seen.add(page.page);
      stored.pages.set(page.path, state);
      if (state.seen.size < state.pages) return;
      put(stored.full, page.complete.full);
      put(stored.outlined, page.complete.outlined);
    },
    delivered(connection, tool, definition) {
      const stored = tools.get(keyOf(connection, tool));
      return stored && stored.hash === hashOf(definition) ? stored : undefined;
    },
  };
}

const jsonType = (value: unknown): string => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);
type Spend = (amount: number) => boolean;

type KeysOf = (value: object) => string[];

const listed = (value: unknown): number => (Array.isArray(value) ? value.length : 0);
const refCost = (ref: unknown): number => (typeof ref === "string" ? 4 * Math.min(ref.length, MAX_PATH_BYTES) : 0);

function cachedKeys(): KeysOf {
  const known = new Map<object, string[]>();
  return (value) => {
    let keys = known.get(value);
    if (!keys) known.set(value, (keys = Object.keys(value)));
    return keys;
  };
}

function couldMatch(schema: unknown, branch: unknown, value: unknown, spend: Spend, keysOf: KeysOf, depth = 0): boolean {
  if (!spend(1)) return true;
  if (branch === false) return false;
  if (!isNode(branch) || depth > 6) return true;
  const next = (other: unknown, v: unknown) => couldMatch(schema, other, v, spend, keysOf, depth + 1);
  const ref = own(branch, "$ref");
  const options = listed(own(branch, "enum"));
  const compared = typeof value === "string" ? (options + 1) * (value.length >> 6) : 0;
  if (!spend(refCost(ref) + listed(own(branch, "type")) + options + compared)) return true;
  const target = refPath(ref);
  if (target !== undefined && !next(lookup(schema, target).value, value)) return false;
  const declared = own(branch, "type");
  if (typeof declared === "string" || Array.isArray(declared)) {
    const types: unknown[] = [declared].flat();
    const type = jsonType(value);
    if (!types.includes(type) && !(type === "number" && types.includes("integer"))) return false;
  }
  if (value === null || typeof value !== "object") {
    const fixed = own(branch, "const");
    if (fixed !== undefined && typeof fixed !== "object" && fixed !== value) return false;
    const choices = own(branch, "enum");
    if (Array.isArray(choices) && choices.every((c) => typeof c !== "object") && !choices.includes(value)) return false;
  } else if (!Array.isArray(value)) {
    const properties = own(branch, "properties");
    const fields = isNode(properties) ? keysOf(value) : [];
    if (!spend(fields.length)) return true;
    for (const key of fields) {
      const v = (value as Node)[key];
      const property = own(properties, key);
      if (property !== undefined && (v === null || typeof v !== "object") && !next(property, v)) return false;
    }
  }
  const all = own(branch, "allOf");
  if (Array.isArray(all) && !all.every((b) => next(b, value))) return false;
  return ["anyOf", "oneOf"].every((key) => {
    const union = own(branch, key);
    return !Array.isArray(union) || union.some((b) => next(b, value));
  });
}
function missingParts(schema: unknown, parts: DeliveredParts | undefined, args: unknown) {
  const missing = new Set<string>();
  const memo = new Map<string, Set<string>>();
  let steps = 0;
  let work = 0;
  let tooDeep = false;
  const keysOf = cachedKeys();
  const spend: Spend = (amount) => (work += amount) <= MAX_WORK;
  const over = () => tooDeep || steps > MAX_STEPS || work > MAX_WORK;

  const inFull = (path: string): boolean => {
    if (!parts) return false;
    if (parts.full.has(path) || parts.full.has("")) return true;
    for (let at = path.indexOf("/", 1); at !== -1; at = path.indexOf("/", at + 1)) if (parts.full.has(path.slice(0, at))) return true;
    return false;
  };
  const shown = (path: string): boolean => !fetchable(path) || inFull(path) || parts?.outlined.has(path) === true;
  const need = (path: string): boolean => {
    if (shown(path)) return true;
    missing.add(path);
    return false;
  };
  const needWhole = (path: string, value: unknown): void => {
    if (over() || !fetchable(path) || inFull(path) || ++steps > MAX_STEPS) return;
    if (!need(path) || typeof value !== "object" || value === null) return;
    const children = keysOf(value);
    if (!spend(children.length)) return;
    for (const key of children) if (spend(path.length + key.length)) needWhole(join(path, key), (value as Node)[key]);
  };
  const walk = (path: string, value: unknown, at: string, depth: number): Set<string> => {
    const none = new Set<string>();
    if (depth > MAX_REF_DEPTH) tooDeep = true;
    if (over() || !spend(1 + path.length + at.length)) return none;
    const key = `${at} ${path}`;
    const done = memo.get(key);
    if (done) return done;
    const undeclared = none;
    memo.set(key, undeclared);
    if (++steps > MAX_STEPS || !need(path)) return undeclared;
    const node = lookup(schema, path).value;
    if (!isNode(node)) return undeclared;
    const keywords = keysOf(node);
    if (!spend(keywords.length)) return undeclared;
    for (const keyword of keywords) if (!OWN_WALK.has(keyword) && spend(path.length + keyword.length)) needWhole(join(path, keyword), node[keyword]);
    const add = (found: Iterable<string>) => {
      for (const where of found) if (undeclared.size < MAX_ASKED) undeclared.add(where);
    };
    const visit = (to: string, v: unknown, where = at) => add(walk(to, v, where, depth + 1));

    const ref = own(node, "$ref");
    const target = spend(refCost(ref)) ? refPath(ref) : undefined;
    if (target !== undefined && lookup(schema, target).found) visit(target, value);

    for (const keyword of ["allOf", "anyOf", "oneOf"]) {
      const branches = own(node, keyword);
      const base = join(path, keyword);
      if (!Array.isArray(branches) || !need(base) || !spend(branches.length)) continue;
      const every = branches.map((_, i) => i);
      if (keyword === "allOf") {
        for (const i of every) if (!over()) visit(join(base, String(i)), value);
        continue;
      }
      const likely = every.filter((i) => couldMatch(schema, branches[i], value, spend, keysOf));
      const results = (likely.length > 0 ? likely : every).map((i) => (over() ? new Set<string>() : walk(join(base, String(i)), value, at, depth + 1)));
      if (results.length > 0 && results.every((r) => r.size > 0)) add(results[0]!);
    }

    if (Array.isArray(value)) {
      const items = own(node, "items");
      const tuple = Array.isArray(items) ? "items" : "prefixItems";
      const fixed = own(node, tuple);
      const count = Array.isArray(fixed) && need(join(path, tuple)) ? fixed.length : 0;
      value.forEach((element, i) => {
        if (over()) return;
        if (i < count) visit(join(join(path, tuple), String(i)), element, join(at, String(i)));
        else if (isNode(items)) visit(join(path, "items"), element, join(at, String(i)));
      });
    } else if (isNode(value)) {
      const properties = own(node, "properties");
      const others = own(node, "additionalProperties");
      const names = keysOf(value);
      if (!spend(names.length)) return undeclared;
      for (const name of names) {
        const v = value[name];
        if (over() || !spend(at.length + name.length)) break;
        const where = join(at, name);
        if (isNode(properties) && Object.hasOwn(properties, name)) {
          const map = join(path, "properties");
          if (need(map)) visit(join(map, name), v, where);
        } else if (isNode(others)) visit(join(path, "additionalProperties"), v, where);
        else if (others === false && !Object.hasOwn(node as Node, "patternProperties")) add([where]);
      }
    }
    return undeclared;
  };

  const undeclared = [...walk("", args, "", 0)];
  return { missing, undeclared, tooLarge: over() };
}
export function checkDelivered(parts: DeliveredParts | undefined, definition: unknown, args: unknown): DeliveryCheck {
  const schema = boundedCopy(own(definition, "inputSchema") ?? {});
  const { missing, undeclared, tooLarge } = missingParts(schema, parts, boundedCopy(args ?? {}));
  if (tooLarge) return { ok: false, paths: [], message: "Not sent. The arguments are too large to check against the schema." };
  if (missing.size > 0) {
    const paths = [...missing]
      .flatMap((path) => {
        const state = parts?.pages.get(path);
        if (!state) return [path];
        return Array.from({ length: state.pages }, (_, i) => i + 1)
          .filter((n) => !state.seen.has(n))
          .map((n) => `${path}#${n}`);
      })
      .slice(0, MAX_ASKED);
    const named = paths.map((path) => `"${path}"`).join(", ");
    return { ok: false, paths, message: `Not sent. First read these parts of the schema, by path: ${named}. Path "" is the outline.` };
  }
  if (undeclared.length > 0) {
    const names = undeclared.slice(0, MAX_ASKED).map((path) => JSON.stringify(tokens(path).join(".").slice(0, 100)));
    return { ok: false, paths: [], message: `Not sent. The schema allows no other arguments than it declares: remove ${names.join(", ")}.` };
  }
  return { ok: true };
}
