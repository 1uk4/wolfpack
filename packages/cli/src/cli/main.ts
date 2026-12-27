/**
 * The CLI entry as a function: parse against the command table, dispatch, and return the exit code.
 * bin/wolfpack.ts is the only caller that turns the code into process.exit (07 §2).
 * Errors go to stderr as `error: <code>: <message>`; with --json as `{"error":{"code","message"}}` (stdout stays for data).
 */
import { buildCtx, parse } from "./parse.js";
import { helpText } from "./help.js";
import { COMMANDS } from "./table.js";
import { toExit } from "./errors.js";
import { c } from "./style.js";

export interface MainIo {
  out: (s: string) => void;
  err: (s: string) => void;
}

const realIo: MainIo = { out: (s) => void process.stdout.write(s), err: (s) => void process.stderr.write(s) };

export async function main(argv: string[], io: MainIo = realIo): Promise<number> {
  try {
    const parsed = parse(argv, COMMANDS);
    if (parsed.kind === "help") {
      io.out(helpText(COMMANDS, parsed.group, parsed.verb));
      return 0;
    }
    const code = await parsed.command.run({ ctx: buildCtx(parsed.flags), args: parsed.args, flags: parsed.flags, rest: parsed.rest });
    return typeof code === "number" ? code : 0;
  } catch (err) {
    const { code, message, exitCode } = toExit(err);
    const dd = argv.indexOf("--");
    if ((dd < 0 ? argv : argv.slice(0, dd)).includes("--json")) io.err(JSON.stringify({ error: { code, message } }) + "\n");
    else io.err(c.red(`error: ${code}: ${message}`) + "\n");
    return exitCode;
  }
}
