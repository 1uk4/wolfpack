/** A devtools command failed. bin.ts prints it and exits with `exitCode` (1 unless given). */
export class CliError extends Error {
  readonly exitCode: number;
  constructor(
    readonly code: string,
    message: string,
    opts: { exitCode?: number } = {},
  ) {
    super(message);
    this.name = "CliError";
    this.exitCode = opts.exitCode ?? 1;
  }
}
