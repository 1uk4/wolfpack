/** Help and the docs reference, both generated from the command table. */

import { COMMANDS, GLOBAL_FLAGS, type ArgSpec, type Command, type FlagSpec } from "./table.js";

const name = (c: Command) => (c.verb ? `${c.group} ${c.verb}` : c.group);
const argText = (a: ArgSpec) => (a.required ? `<${a.name}>` : `[${a.name}]`) + (a.variadic ? "..." : "");
const flagText = (f: FlagSpec) => `${f.short ? `-${f.short}, ` : ""}--${f.name}${f.type === "boolean" ? "" : f.type === "list" ? " <k=v>..." : ` <${f.type === "number" ? "n" : "value"}>`}`;
export const usageLine = (c: Command) => [name(c), ...c.args.map(argText), c.passthrough ? "[args...]" : ""].filter(Boolean).join(" ");

function flagLines(flags: FlagSpec[]): string[] {
  return flags.map((f) => `  ${flagText(f).padEnd(26)}${f.summary ?? ""}`.trimEnd());
}

/** `--help` text: top level with no group, one group (all its verbs) with one. */
export function helpText(commands: Command[] = COMMANDS, group?: string, verb?: string): string {
  const pick = group ? commands.filter((c) => c.group === group && (!verb || c.verb === verb)) : commands;
  if (group && !pick.length) return helpText(commands);
  const lines = [group ? `wolfpack ${group}${verb ? ` ${verb}` : ""}` : "wolfpack: wolf management CLI", "", "COMMANDS"];
  for (const c of pick) lines.push(`  ${usageLine(c).padEnd(34)}${c.summary}`);
  const flags = pick.length === 1 ? pick[0]!.flags : group ? [...new Map(pick.flatMap((c) => c.flags).map((f) => [f.name, f])).values()] : [];
  if (flags.length) lines.push("", "FLAGS", ...flagLines(flags));
  lines.push("", "GLOBAL FLAGS", ...flagLines(GLOBAL_FLAGS));
  if (!group) lines.push("", "Run `wolfpack <command> --help` for a command's flags.");
  return lines.join("\n") + "\n";
}

/** Markdown command reference for docs/architecture/cli-commands.md. */
export function docsMarkdown(commands: Command[] = COMMANDS): string {
  const out = [
    "# CLI command reference",
    "",
    "Generated from `packages/cli/src/cli/table.ts` by `pnpm --filter @wolfpack/cli cli:docs`. Do not edit by hand.",
    "",
    "## Global flags",
    "",
    ...GLOBAL_FLAGS.map((f) => `- \`${flagText(f)}\`: ${f.summary ?? ""}`),
  ];
  for (const g of [...new Set(commands.map((c) => c.group))]) {
    out.push("", `## ${g}`);
    for (const c of commands.filter((x) => x.group === g)) {
      out.push("", `### \`${usageLine(c)}\``, "", c.summary);
      if (c.legacy) out.push("", `Legacy: parses its own argv (${c.legacy}); the rest of the command line is passed to it unchanged.`);
      if (c.flags.length) out.push("", ...c.flags.map((f) => `- \`${flagText(f)}\`${f.summary ? `: ${f.summary}` : ""}`));
    }
  }
  return out.join("\n") + "\n";
}
