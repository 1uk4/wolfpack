import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * This machine's hub host id: `hostId` in the local workerd's hub.json (written when the machine is paired). Undefined when there is no
 * such file (not paired); a file that exists but cannot be read as JSON is reported through `warn` and treated as absent.
 */
export async function readLocalMachine(configDir?: string, warn: (m: string) => void = () => {}): Promise<string | undefined> {
  const dir = configDir ?? (await import("@wolfpack/client/node")).workerdConfigDir();
  const file = join(dir, "hub.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  try {
    const j = JSON.parse(text) as { hostId?: unknown };
    return typeof j.hostId === "string" && j.hostId ? j.hostId : undefined;
  } catch (e) {
    warn(`${file} is not valid JSON (${e instanceof Error ? e.message : String(e)}); this machine's name is unknown, pass --machine`);
    return undefined;
  }
}

export interface JoinedHub {
  hubUrl: string;
  /** The worker token minted at join: it can read machines and the pack but not create wolves. */
  token?: string;
  hostId?: string;
}

/** The paired hub from the local workerd's hub.json, or undefined when absent or unreadable. */
export async function readJoinedHub(configDir?: string): Promise<JoinedHub | undefined> {
  const dir = configDir ?? (await import("@wolfpack/client/node")).workerdConfigDir();
  try {
    const j = JSON.parse(readFileSync(join(dir, "hub.json"), "utf8")) as { hubUrl?: unknown; token?: unknown; hostId?: unknown };
    if (typeof j.hubUrl !== "string" || !j.hubUrl) return undefined;
    return {
      hubUrl: j.hubUrl,
      ...(typeof j.token === "string" && j.token ? { token: j.token } : {}),
      ...(typeof j.hostId === "string" && j.hostId ? { hostId: j.hostId } : {}),
    };
  } catch {
    return undefined;
  }
}
