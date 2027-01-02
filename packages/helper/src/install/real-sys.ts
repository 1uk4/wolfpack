import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  chownSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Sys, TOO_LONG } from "./sys.js";

const MAX_REPLY = 4 * 1024 * 1024;
const ENV = { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LANG: "C", LC_ALL: "C" };

function lock(path: string, seconds: number) {
  const holder = ["/bin/sh", "-c", "echo held && exec cat"];
  const child = spawn("/usr/bin/flock", ["-w", String(seconds), "-E", "75", path, ...holder], {
    cwd: "/",
    env: ENV,
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  child.stdin.on("error", () => {});
  return new Promise<(() => void) | "busy" | "failed">((resolve) => {
    child.stdout.once("data", () => resolve(() => void child.stdin.end()));
    child.on("error", () => resolve("failed"));
    child.on("exit", (code) => resolve(code === 75 ? "busy" : "failed"));
  });
}

function flush(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function replace(path: string, make: (temp: string) => void): void {
  const temp = `${path}.new`;
  rmSync(temp, { force: true, recursive: true });
  make(temp);
  renameSync(temp, path);
  flush(dirname(path));
}

const withMode = (temp: string, mode: number) => {
  chmodSync(temp, mode);
  flush(temp);
};

export const realSys: Sys = {
  platform: process.platform,
  arch: process.arch,
  uid: process.getuid?.() ?? -1,
  stat(path) {
    try {
      const s = lstatSync(path);
      const kind = s.isFile() ? "file" : s.isDirectory() ? "dir" : s.isSymbolicLink() ? "link" : "other";
      return { kind, uid: s.uid, gid: s.gid, mode: s.mode & 0o7777 };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  },
  read: (path) => readFileSync(path),
  readlink: (path) => readlinkSync(path),
  list: (path) => (existsSync(path) ? readdirSync(path) : []),
  mkdir(path, mode, owner) {
    if (!existsSync(dirname(path))) realSys.mkdir(dirname(path), 0o755);
    if (!existsSync(path)) mkdirSync(path, { mode: 0o700 });
    const s = lstatSync(path);
    if (!s.isDirectory()) throw new Error(`${path} is not a folder`);
    const { uid, gid } = owner ?? { uid: process.geteuid!(), gid: process.getegid!() };
    if (s.uid !== uid || s.gid !== gid) chownSync(path, uid, gid);
    chmodSync(path, mode);
    flush(dirname(path));
  },
  write(path, data, mode) {
    replace(path, (temp) => {
      writeFileSync(temp, data, { flag: "wx", mode });
      withMode(temp, mode);
    });
  },
  create(path, mode) {
    try {
      closeSync(openSync(path, "wx", mode));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  },
  copy(from, to, mode) {
    replace(to, (temp) => {
      copyFileSync(from, temp);
      withMode(temp, mode);
    });
  },
  link(target, path) {
    replace(path, (temp) => symlinkSync(target, temp));
  },
  rename(from, to) {
    renameSync(from, to);
    flush(dirname(to));
  },
  remove(path) {
    rmSync(path, { recursive: true, force: true });
    if (existsSync(dirname(path))) flush(dirname(path));
  },
  run(command, args, quiet, input) {
    const ran = spawnSync(command, args, {
      cwd: "/",
      env: ENV,
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
      stdio: [input === undefined ? "ignore" : "pipe", quiet ? "ignore" : "pipe", "ignore"],
      ...(input === undefined ? {} : { input }),
    });
    return { status: ran.status ?? 1, stdout: ran.stdout ?? "" };
  },
  sleep: (ms) => sleep(ms),
  now: () => performance.now(),
  socket(path, line) {
    return new Promise((resolve) => {
      let connected = false;
      const chunks: Buffer[] = [];
      let bytes = 0;
      const c = net.connect(path);
      const done = () => {
        clearTimeout(timer);
        c.destroy();
        const line = () => Buffer.concat(chunks).toString("utf8").split("\n")[0];
        resolve(bytes > MAX_REPLY ? TOO_LONG : connected ? line() : undefined);
      };
      const timer = setTimeout(done, 2000);
      c.on("connect", () => {
        connected = true;
        if (line === undefined) done();
        else c.write(`${line}\n`);
      });
      c.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        bytes += chunk.length;
        if (chunk.includes("\n") || bytes > MAX_REPLY) done();
      });
      c.on("error", done);
      c.on("close", done);
    });
  },
  lock,
};
