#!/usr/bin/env node
/**
 * wolfpack CLI entry point: parse against the command table, then dispatch.
 * Commands, flags, help and docs all come from ../cli/table.ts.
 *
 * This is the ONLY file that calls process.exit. Command code returns an exit code or throws a typed
 * error (cli/errors.ts); the catch below prints it and maps it to the 0-9 exit table (07 §2).
 * Errors go to stderr as `error: <code>: <message>`. With --json they go to stderr as the contract's
 * error body, `{"error":{"code","message"}}` (stdout stays reserved for the command's data).
 */

import { buildCtx, parse } from "../cli/parse.js";
import { helpText } from "../cli/help.js";
import { COMMANDS } from "../cli/table.js";
import { toExit } from "../cli/errors.js";
import { c } from "../cli/style.js";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  try {
    const parsed = parse(argv, COMMANDS);
    if (parsed.kind === "help") {
      process.stdout.write(helpText(COMMANDS, parsed.group, parsed.verb));
      return;
    }
    const code = await parsed.command.run({ ctx: buildCtx(parsed.flags), args: parsed.args, flags: parsed.flags, rest: parsed.rest });
    if (typeof code === "number" && code !== 0) process.exit(code);
  } catch (err) {
    const { code, message, exitCode } = toExit(err);
    if (argv.includes("--json")) console.error(JSON.stringify({ error: { code, message } }));
    else console.error(c.red(`error: ${code}: ${message}`));
    process.exit(exitCode);
  }
}

main();
