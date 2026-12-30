import { lstatSync, readlinkSync } from "node:fs";

const SYSTEM_LINKS = ["/bin", "/sbin", "/lib", "/lib64"];
const ETC = ["passwd", "group", "hosts", "nsswitch.conf", "ld.so.cache", "localtime", "alternatives", "ssl/certs", "ca-certificates"];

const system = (path) => {
  try {
    return lstatSync(path).isSymbolicLink() ? ["--symlink", readlinkSync(path), path] : ["--ro-bind", path, path];
  } catch {
    return [];
  }
};

export function sandboxArgs({ root, dir, uid, gid, readOnly, hidden }) {
  return [
    ["--unshare-user", "--uid", String(uid), "--gid", String(gid), "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--die-with-parent"],
    ["--ro-bind", "/usr", "/usr"],
    ...SYSTEM_LINKS.map(system),
    ...ETC.map((name) => ["--ro-bind-try", `/etc/${name}`, `/etc/${name}`]),
    ["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"],
    process.execPath.startsWith("/usr/") ? [] : ["--ro-bind", process.execPath, process.execPath],
    ["--ro-bind", root, root, "--bind", dir, dir],
    ...hidden.map((path) => ["--tmpfs", path]),
    ...readOnly.map((path) => ["--ro-bind", path, path]),
    ["--remount-ro", "/", "--chdir", dir],
  ].flat();
}
