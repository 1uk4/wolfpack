/**
 * Typed CLI errors (07 §2). Command code throws; only bin/wolfpack.ts turns an error into output and an exit code.
 * The exit code comes from the error code through @wolfpack/protocol's `cliExitCode` (one table, not copied here).
 */
import { cliExitCode, type V1ErrorCode } from "@wolfpack/protocol";
import { V1ClientError } from "@wolfpack/client";
import { UsageError } from "./parse.js";

/** Unknown or SDK-local codes (timeout, unavailable, a command's own "failed") fall back to 1 inside cliExitCode. */
function exitFor(code: string): number {
  return cliExitCode(code as V1ErrorCode);
}

export class CliError extends Error {
  readonly exitCode: number;
  /**
   * @param code error code; a protocol code maps through the exit table, anything else exits 1 unless `exitCode` is given.
   * Ad-hoc codes in use: "failed" (a command's own failure), "cancelled" (Ctrl-C in a prompt, exit 130, the one documented exception).
   */
  constructor(
    readonly code: string,
    message: string,
    opts: { exitCode?: number } = {},
  ) {
    super(message);
    this.name = "CliError";
    this.exitCode = opts.exitCode ?? exitFor(code);
  }
}

export interface ExitInfo {
  code: string;
  message: string;
  exitCode: number;
}

/** Reduce any thrown value to what the entry point prints and exits with. Unknown errors are code "internal", exit 1. */
export function toExit(err: unknown): ExitInfo {
  if (err instanceof UsageError) return { code: "usage", message: err.message, exitCode: 2 };
  if (err instanceof CliError) return { code: err.code, message: err.message, exitCode: err.exitCode };
  if (err instanceof V1ClientError) return { code: err.code, message: err.message, exitCode: exitFor(err.code) };
  return { code: "internal", message: err instanceof Error ? err.message : String(err), exitCode: 1 };
}
