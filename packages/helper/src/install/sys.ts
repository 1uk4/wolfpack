export interface Stat {
  kind: "file" | "dir" | "link" | "other";
  uid: number;
  gid: number;
  mode: number;
}

interface Ran {
  status: number;
  stdout: string;
}

export const TOO_LONG = "\ntoo long";

export interface Sys {
  platform: string;
  arch: string;
  uid: number;
  stat(path: string): Stat | undefined;
  read(path: string): Buffer;
  readlink(path: string): string;
  list(path: string): string[];
  mkdir(path: string, mode: number, owner?: { uid: number; gid: number }): void;
  write(path: string, data: string | Uint8Array, mode: number): void;
  create(path: string, mode: number): void;
  copy(from: string, to: string, mode: number): void;
  link(target: string, path: string): void;
  rename(from: string, to: string): void;
  remove(path: string): void;
  /** `input` goes to standard input, for what may not be an argument. */
  run(command: string, args: string[], quiet?: boolean, input?: string): Ran;
  sleep(ms: number): Promise<void>;
  now(): number;
  socket(path: string, line?: string): Promise<string | undefined>;
  lock(path: string, seconds: number): Promise<(() => void) | "busy" | "failed">;
}

export interface Talk {
  say(line: string): void;
  ask(question: string): Promise<string>;
}

export class Refusal extends Error {}

export const printable = (text: string) => text.replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
