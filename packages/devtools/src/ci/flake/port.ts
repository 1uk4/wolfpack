/** Everything `flake` touches outside its own code, so tests need no network, git or disk. */
export interface FlakePort {
  /** Run `gh` with an argument array; returns stdout, throws when gh is missing or fails. */
  gh(args: string[]): string;
  /** `env` is added to the process environment. */
  git(args: string[], env?: Record<string, string>): string;
  /** The flake log's text, "" when there is none yet. */
  readLog(path: string): string;
  appendLog(path: string, text: string): void;
  now(): Date;
  print(text: string): void;
  warn(text: string): void;
}
