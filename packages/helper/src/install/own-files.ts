import { join } from "node:path";
import { CURRENT_FILES, DROP_IN, ETC, LAUNCHER, LIB, UNIT_FILES, UNITS } from "./layout.js";
import type { Sys } from "./sys.js";

const each = (folder: string, names: string[]) => names.flatMap((name) => [join(folder, name), join(folder, `${name}.new`)]);

function removeAll(sys: Sys, own: string[], folders: string[]): string[] {
  for (const path of own) sys.remove(path);
  const left: string[] = [];
  for (const folder of folders) {
    const others = sys.list(folder).map((name) => join(folder, name));
    if (!others.length) sys.remove(folder);
    else left.push(...others.filter((path) => !folders.includes(path)));
  }
  return left;
}

export function removeSettings(sys: Sys): string[] {
  const own = [...each(UNITS, UNIT_FILES), ...each(DROP_IN, ["groups.conf"]), ...each(ETC, ["config.json"])];
  return removeAll(sys, own, [DROP_IN, ETC]);
}

export function removeProgram(sys: Sys): string[] {
  const versions = join(LIB, "versions");
  const made = sys.list(versions).filter((name) => /^[0-9a-f]{16}(\.tmp)?$/.test(name));
  const own = [...each(LIB, ["current", ...CURRENT_FILES]), LAUNCHER, `${LAUNCHER}.new`, ...made.map((name) => join(versions, name))];
  return removeAll(sys, own, [versions, LIB]);
}
