#!/usr/bin/env node
/**
 * wolfpack CLI entry point: parse against the command table, then dispatch.
 * Commands, flags, help and docs all come from ../cli/table.ts.
 */

import { parse, UsageError } from "../cli/parse.js";
import { helpText } from "../cli/help.js";
import { COMMANDS } from "../cli/table.js";

const red = (s: string) => `\x1b[31m${s}\x1b[0m`;

async function main(): Promise<void> {
  try {
    const parsed = parse(process.argv.slice(2), COMMANDS);
    if (parsed.kind === "help") {
      process.stdout.write(helpText(COMMANDS, parsed.group, parsed.verb));
      return;
    }
    const code = await parsed.command.run({ args: parsed.args, flags: parsed.flags, rest: parsed.rest });
    if (typeof code === "number" && code !== 0) process.exit(code);
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(red(`error: usage: ${err.message}`));
      process.exit(2);
    }
    console.error(red(err instanceof Error ? err.message : String(err)));
    process.exit(1);
  }
}

main();
