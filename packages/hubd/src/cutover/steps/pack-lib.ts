import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { packFile, registryFile, tokensFile } from "../../layout.js";
import type { CutoverContext } from "../types.js";

export { packFile, registryFile };

/** The pack identity for a cutover: flags win, defaults id `home` / "Home pack", owner from existing tokens. Throws when the owner is unknown or ambiguous. */
export function resolveIdentity(ctx: CutoverContext): { packId: string; name: string; owner: string } {
  const o = ctx.options ?? {};
  let owner = o.owner;
  if (!owner) {
    const owners = new Set<string>();
    try {
      const j = JSON.parse(readFileSync(tokensFile(ctx.hubData), "utf8")) as { tokens?: Array<{ owner?: unknown }> };
      for (const t of j.tokens ?? []) if (typeof t.owner === "string" && t.owner) owners.add(t.owner);
    } catch {
      /* no tokens file */
    }
    if (owners.size === 0) throw new Error("no owner found in auth/tokens.json; pass --owner <name>");
    if (owners.size > 1) throw new Error(`device tokens disagree on the owner (${[...owners].sort().join(", ")}); pass --owner <name>`);
    owner = [...owners][0]!;
  }
  return { packId: o.packId ?? "home", name: o.packName ?? "Home pack", owner };
}

/** The models block from --models-from (its `models:` key, else the whole mapping). */
export function readModels(file: string): Record<string, unknown> {
  const doc = parse(readFileSync(file, "utf8")) as unknown;
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) throw new Error(`${file}: models file must be a YAML mapping`);
  const m = (doc as { models?: unknown }).models ?? doc;
  if (typeof m !== "object" || m === null || Array.isArray(m)) throw new Error(`${file}: models must be a mapping`);
  return m as Record<string, unknown>;
}

export const packExists = (ctx: CutoverContext) => existsSync(packFile(ctx.hubData));
