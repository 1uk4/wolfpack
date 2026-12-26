#!/usr/bin/env node
/**
 * wolfpack-dev: the build tooling of the wolfpack repo. Not published; `.wolfpack/commands.yaml` runs it through `wolfpack run`.
 *   wolfpack-dev test|pr|release|preview|stack|sandbox|flake [args…]
 * Each command parses its own argv. This is the only file that calls process.exit.
 */
import { CliError } from "./errors.js";
import { c } from "./style.js";

const USAGE = "Usage: wolfpack run <test|pr|release|preview|stack|sandbox> -- [args…]";

async function dispatch(name: string | undefined, rest: string[]): Promise<number> {
  switch (name) {
    case "test":
      return (await import("./commands/test.js")).testCmd(["test", ...rest]);
    case "preview":
      return (await import("./commands/preview.js")).previewCmd(rest);
    case "stack":
      return (await import("./commands/stack.js")).stackCmd(rest);
    case "sandbox":
      await (await import("./commands/sandbox.js")).sandboxCmd(rest);
      return 0;
    case "release": {
      const { execFileSync } = await import("node:child_process");
      const { runReleaseCli, DEFAULT_PUBLISH_REF } = await import("./release-args.js");
      const { loadConfig } = await import("@wolfpack/cli/config");
      const ref: unknown = loadConfig().release?.publishRef; // yaml can hold any type
      await runReleaseCli(rest, {
        dispatch: (r) => execFileSync("gh", ["workflow", "run", "release-main.yml", "--ref", r, "-f", `ref=${r}`], { stdio: "inherit" }),
        release: (await import("./commands/release.js")).releaseCmd,
        defaultRef: typeof ref === "string" && ref.trim() ? ref.trim() : DEFAULT_PUBLISH_REF,
        print: (t) => process.stdout.write(t),
      });
      return 0;
    }
    case "pr": {
      const argv = ["pr", ...rest];
      const { postMergeCmd, prCmd } = await import("./commands/pr.js");
      if (rest[0] === "post-merge") {
        await postMergeCmd((await import("./pr-post-merge.js")).parsePostMergeArgs(argv));
        return 0;
      }
      if (rest[0] !== "prepare")
        throw new CliError(
          "usage",
          "Usage: wolfpack run pr -- prepare [--full] [--dry-run] [--base stable] | wolfpack run pr -- post-merge [--dry-run] [--apply]",
          { exitCode: 2 },
        );
      await prCmd((await import("./pr-prepare.js")).parsePrArgs(argv));
      return 0;
    }
    case "flake":
      return (await import("./commands/flake.js")).flakeCmd(rest);
    default:
      throw new CliError("usage", USAGE, { exitCode: 2 });
  }
}

async function main(): Promise<void> {
  const [name, ...rest] = process.argv.slice(2);
  try {
    const code = await dispatch(name, rest);
    if (code !== 0) process.exit(code);
  } catch (err) {
    if (err instanceof CliError) {
      console.error(c.red(`error: ${err.code}: ${err.message}`));
      process.exit(err.exitCode);
    }
    console.error(c.red(`error: ${err instanceof Error ? err.message : String(err)}`));
    process.exit(1);
  }
}

void main();
