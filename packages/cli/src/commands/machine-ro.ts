/** `machine ro-setup <ssh-target> --name <alias>`: read-only investigator account over the existing admin ssh. */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { UsageError } from "../cli/parse.js";
import { roConfigBlock, roOpsLine, roPaths, roRemoteScript, targetHost, writeRoConfig } from "../core/ro-account.js";
import { sshKeyArgs } from "../core/ssh-helper.js";

/** Runs the setup script on the target through ssh and returns ssh's exit code. */
type Runner = (args: string[], script: string) => Promise<number>;

const sshRunner: Runner = (args, script) =>
  new Promise<number>((res, rej) => {
    const c = spawn("ssh", args, { stdio: ["pipe", "inherit", "inherit"] });
    c.on("error", rej);
    c.on("close", (n) => res(n ?? 1));
    c.stdin.end(script);
  });

export async function machineRoSetup(
  target: string,
  opts: { name?: string; dryRun?: boolean; adminKey?: string; home?: string; run?: Runner },
): Promise<string> {
  const alias = opts.name;
  if (!alias || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(alias)) throw new UsageError("--name <alias> is required (letters, digits . _ -, not starting with -)");
  if (!/^[A-Za-z0-9][A-Za-z0-9._@:-]*$/.test(target)) throw new UsageError("the ssh target must start with a letter or digit and use only A-Z a-z 0-9 . _ @ -");
  if ((target.match(/@/g) ?? []).length > 1) throw new UsageError("the ssh target has more than one @");
  if (target.includes(":")) throw new UsageError("host:port targets are not supported; set the port in your ssh config");
  const home = opts.home ?? homedir();
  const p = roPaths(home, alias);
  const block = roConfigBlock(alias, targetHost(target), p.key);
  if (opts.dryRun) {
    return [
      `# dry run: nothing generated, nothing connected`,
      `# remote script (run as root on ${target}):`,
      roRemoteScript("ssh-ed25519 AAAAdryrunkey wolfpack-ro-dry-run"),
      `# key (generated if missing): ${p.key}`,
      `# ${p.config} gets:`,
      block,
      `# ${p.userConfig} gets once (after a backup): Include "${p.config}"`,
      roOpsLine(alias),
    ].join("\n");
  }
  if (!existsSync(p.key)) {
    mkdirSync(dirname(p.key), { recursive: true, mode: 0o700 });
    const r = spawnSync("ssh-keygen", ["-t", "ed25519", "-N", "", "-C", `${alias}-ro`, "-f", p.key], { stdio: "ignore" });
    if (r.status !== 0) throw new Error("ssh-keygen failed");
  }
  if (!existsSync(`${p.key}.pub`))
    throw new Error(`public key ${p.key}.pub is missing; remove ${p.key} and run again to generate a new pair, or restore the .pub`);
  const script = roRemoteScript(readFileSync(`${p.key}.pub`, "utf8").trim());
  const args = [...(opts.adminKey ? sshKeyArgs(opts.adminKey) : []), "-o", "BatchMode=yes", "--", target, "sh", "-s"];
  const code = await (opts.run ?? sshRunner)(args, script);
  if (code !== 0) throw new Error(`ro-setup script failed on ${target} (exit ${code}); no ssh config was written`);
  writeRoConfig(home, alias, block);
  return [`✓ ${alias}-ro ready (key ${p.key}, config ${p.config})`, "add to your ops notes:", `  ${roOpsLine(alias)}`].join("\n");
}
