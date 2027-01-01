import { printable, type Sys } from "./install/sys.js";
import { UserSchema } from "./statement.js";

const ADMIN_GROUPS = ["root", "sudo", "wheel", "admin", "docker", "lxd"];

const LIMIT =
  "The check for administrator rights looks only at the groups root, sudo, wheel, admin, docker and lxd and at user number 0. It does not see sudo rules for single accounts, polkit rules or other ways to get administrator rights.";

function rows(sys: Pick<Sys, "run">, database: "passwd" | "group"): string[][] | undefined {
  try {
    const { status, stdout } = sys.run("getent", [database]);
    if (status !== 0 || !stdout.trim()) return undefined;
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split(":"));
  } catch {
    return undefined;
  }
}

const unknown = (user: string) => `WARNING: Couldn't check whether "${printable(user)}" has administrator rights.`;

function named(sys: Pick<Sys, "run">, name: string): string[][] | undefined {
  try {
    const { status, stdout } = sys.run("getent", ["group", name]);
    if (status === 2) return [];
    if (status !== 0) return undefined;
    const found = stdout
      .split("\n")
      .map((line) => line.split(":"))
      .filter((row) => row[0] === name);
    return found.length ? found : undefined;
  } catch {
    return undefined;
  }
}

function lookedUp(sys: Pick<Sys, "run">, user: string): string[] | undefined {
  try {
    const { status, stdout } = sys.run("getent", ["passwd", user]);
    if (status !== 0) return undefined;
    return stdout
      .split("\n")
      .map((line) => line.split(":"))
      .find((row) => row[0] === user);
  } catch {
    return undefined;
  }
}

function groupIds(sys: Pick<Sys, "run">, user: string): string[] | undefined {
  try {
    const { status, stdout } = sys.run("id", ["-G", user]);
    return status === 0 && /^\d+( \d+)*$/.test(stdout.trim()) ? stdout.trim().split(" ") : undefined;
  } catch {
    return undefined;
  }
}

export function adminWarnings(sys: Pick<Sys, "run">, users: string[]): string[] {
  const accounts = rows(sys, "passwd");
  const groups = rows(sys, "group");
  const byName = ADMIN_GROUPS.map((name) => named(sys, name));
  const admin = [...(groups ?? []).filter((g) => ADMIN_GROUPS.includes(g[0]!)), ...byName.flatMap((found) => found ?? [])];
  const lines = users.flatMap((user) => {
    const usable = UserSchema.safeParse(user).success;
    const account = accounts?.find((a) => a[0] === user) ?? (usable ? lookedUp(sys, user) : undefined);
    const ids = usable && account ? groupIds(sys, user) : undefined;
    const member = ADMIN_GROUPS.filter((name) =>
      admin.some((g) => g[0] === name && account && (g[2] === account[3] || ids?.includes(g[2]!) || (g[3] ?? "").split(",").includes(user))),
    );
    const found = [...(account?.[2] === "0" ? ["it has user number 0"] : []), ...member.map((name) => `it is in the group "${name}"`)];
    const warnings = found.map((why) => `WARNING: "${printable(user)}" has or can get administrator rights: ${why}.`);
    return ids && groups && !byName.includes(undefined) ? warnings : [...warnings, unknown(user)];
  });
  return [...lines, LIMIT];
}
