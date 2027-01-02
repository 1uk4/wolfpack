import { parseArgs } from "node:util";
import { Refusal } from "./sys.js";

export const USAGE =
  "usage: install.mjs install [--from <folder>] | update [--from <folder>] [--change-wolves] | rollback [--to <version>] | enrol | status | uninstall [--keep-state]";

const OPTIONS = {
  from: { type: "string" },
  to: { type: "string" },
  "change-wolves": { type: "boolean" },
  "keep-state": { type: "boolean" },
} as const;

function parsed(rest: string[]) {
  try {
    return parseArgs({ args: rest, options: OPTIONS });
  } catch {
    throw new Refusal(USAGE);
  }
}

export function readArgs([command, ...rest]: string[]) {
  const { values, positionals } = parsed(rest);
  if (positionals.length || (values.to !== undefined && command !== "rollback")) throw new Refusal(USAGE);
  return { command, values };
}
