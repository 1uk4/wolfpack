/** Raw disk calls of the workspace-shape, pending-promote, kb-retire and kb-rebuild services, as-is: no parsing, no error policy (work-wolfpack-Xh0dUUm). */
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";

export interface B5FilesPort {
  /** utf8 text; throws like readFileSync. */
  readTextSync(path: string): string;
  exists(path: string): boolean;
  /** File names; throws like readdirSync. */
  listDirSync(dir: string): string[];
  /** `rm -rf`. */
  removeTreeSync(path: string): void;
  /** File names; rejects like readdir (ENOENT included). */
  listDir(dir: string): Promise<string[]>;
  /** `rm -rf`. */
  removeTree(path: string): Promise<void>;
}

export function createB5FilesPort(): B5FilesPort {
  return {
    readTextSync: (path) => readFileSync(path, "utf8"),
    exists: (path) => existsSync(path),
    listDirSync: (dir) => readdirSync(dir),
    removeTreeSync: (path) => rmSync(path, { recursive: true, force: true }),
    listDir: (dir) => readdir(dir),
    removeTree: (path) => rm(path, { recursive: true, force: true }),
  };
}
