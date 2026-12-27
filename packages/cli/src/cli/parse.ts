/**
 * Table-driven argv parser. Matches `group verb`, then reads flags and positionals against the
 * command's declaration plus the global flags. Anything not declared is a UsageError: never dropped.
 */

import { COMMANDS, GLOBAL_FLAGS, type Command, type Ctx, type FlagSpec, type Flags } from "./table.js";

/** The global flags, raw. Built once per invocation and handed to every handler. `--workspace` defaults to the spawning thread (WOLFPACK_THREAD_ID, set in an agent's shell), else none. */
export function buildCtx(flags: Flags, env: Record<string, string | undefined> = process.env): Ctx {
  const str = (k: string) => (typeof flags[k] === "string" ? (flags[k] as string) : undefined);
  return {
    hub: str("hub"),
    token: str("token"),
    workspace: str("workspace") ?? (env.WOLFPACK_THREAD_ID || undefined),
    wolf: str("wolf"),
    profile: str("profile"),
    json: flags.json === true,
    yes: flags.yes === true,
    idempotencyKey: str("idempotency-key"),
  };
}

/** A malformed command line. The entry point prints `error: usage: <message>` and exits 2. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export type Parsed = { kind: "help"; group?: string; verb?: string } | { kind: "run"; command: Command; args: string[]; flags: Flags; rest: string[] };

const HELP_WORDS = new Set(["help", "--help", "-h"]);

export function parse(argv: string[], commands: Command[] = COMMANDS): Parsed {
  const [group, ...tail] = argv;
  if (group === undefined || HELP_WORDS.has(group)) return tail[0] ? { kind: "help", group: tail[0] } : { kind: "help" };

  const inGroup = commands.filter((c) => c.group === group);
  if (!inGroup.length) throw new UsageError(`unknown command "${group}" (see wolfpack --help)`);

  const passthrough = inGroup.find((c) => c.passthrough && (!c.passthroughVerbs || (tail[0] !== undefined && c.passthroughVerbs.includes(tail[0]))));
  if (passthrough) return { kind: "run", command: passthrough, args: [], flags: {}, rest: tail };

  let command = inGroup.find((c) => c.verb === undefined && !c.passthrough);
  let rest = tail;
  if (!command) {
    const verb = tail[0];
    if (verb === undefined || verb === "--help" || verb === "-h") return { kind: "help", group };
    command = inGroup.find((c) => c.verb === verb);
    if (!command)
      throw new UsageError(
        `unknown verb "${verb}" for "${group}" (one of: ${inGroup
          .flatMap((c) => c.passthroughVerbs ?? [c.verb])
          .filter((v): v is string => v !== undefined)
          .join(", ")})`,
      );
    rest = tail.slice(1);
  }

  const name = `${command.group}${command.verb ? ` ${command.verb}` : ""}`;
  const specs: FlagSpec[] = [...command.flags, ...GLOBAL_FLAGS];
  const flags: Flags = {};
  const args: string[] = [];

  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i]!;
    if (tok === "--") {
      args.push(...rest.slice(i + 1));
      break;
    }
    if (!tok.startsWith("-") || tok === "-") {
      args.push(tok);
      continue;
    }
    const eq = tok.startsWith("--") ? tok.indexOf("=") : -1;
    const key = eq > 0 ? tok.slice(2, eq) : tok.startsWith("--") ? tok.slice(2) : tok.slice(1);
    const spec = specs.find((f) => (tok.startsWith("--") ? f.name === key : f.short === key));
    if (!spec) {
      const flag = eq > 0 ? tok.slice(0, eq) : tok;
      const removed =
        flag === "--subscription" ? "; the flag was removed (API keys only), see packages/engine/src/providers/README.md for provider plug-ins" : "";
      throw new UsageError(`unknown flag ${flag} for "${name}"${removed}`);
    }
    if (spec.name === "help") return { kind: "help", group: command.group, verb: command.verb };
    if (spec.type === "boolean") {
      if (eq > 0) throw new UsageError(`flag --${spec.name} takes no value`);
      flags[spec.name] = true;
      continue;
    }
    let value: string;
    if (eq > 0) {
      value = tok.slice(eq + 1);
      if (value === "") throw new UsageError(`flag --${spec.name} needs a value`);
    } else {
      const next = rest[i + 1];
      if (next === undefined || next.startsWith("--")) throw new UsageError(`flag --${spec.name} needs a value`);
      value = next;
      i++;
    }
    if (spec.type === "number") {
      const num = Number(value);
      if (value.trim() === "" || Number.isNaN(num)) throw new UsageError(`flag --${spec.name} needs a number, got "${value}"`);
      flags[spec.name] = num;
    } else if (spec.type === "list") {
      const prev = flags[spec.name];
      flags[spec.name] = [...(Array.isArray(prev) ? prev : []), value];
    } else flags[spec.name] = value;
  }

  const variadic = command.args.some((a) => a.variadic);
  const missing = command.args.find((a, i) => a.required && args[i] === undefined);
  if (missing) throw new UsageError(`"${name}" needs <${missing.name}>`);
  if (!variadic && args.length > command.args.length) throw new UsageError(`unexpected argument "${args[command.args.length]}" for "${name}"`);

  return { kind: "run", command, args, flags, rest: [] };
}
