/**
 * Laptop detection for the hub link hello (`laptop: true` makes a clean close show as "asleep").
 * macOS is always a laptop (kept as before). Linux: a power supply of type Battery, or a portable DMI chassis type.
 * Filesystem reads are injected so tests never touch the real /sys.
 */
import { readdirSync, readFileSync } from "node:fs";

export interface LaptopFs {
  readFile(path: string): string;
  readDir(path: string): string[];
}

const realFs: LaptopFs = {
  readFile: (p) => readFileSync(p, "utf8"),
  readDir: (p) => readdirSync(p),
};

const POWER_SUPPLY = "/sys/class/power_supply";
const CHASSIS_TYPE = "/sys/class/dmi/id/chassis_type";
/** DMI chassis types: 8 portable, 9 laptop, 10 notebook, 14 sub notebook, 31 convertible, 32 detachable. */
const PORTABLE_CHASSIS = new Set([8, 9, 10, 14, 31, 32]);

/** A peripheral's battery (wireless mouse, keyboard) reports scope "Device"; it says nothing about the machine. */
function isDeviceScope(fs: LaptopFs, name: string): boolean {
  try {
    return fs.readFile(`${POWER_SUPPLY}/${name}/scope`).trim() === "Device";
  } catch {
    return false;
  }
}

export function detectLaptop(o: { platform?: string; fs?: LaptopFs } = {}): boolean {
  const platform = o.platform ?? process.platform;
  if (platform === "darwin") return true;
  if (platform !== "linux") return false;
  const fs = o.fs ?? realFs;
  try {
    for (const name of fs.readDir(POWER_SUPPLY)) {
      try {
        if (fs.readFile(`${POWER_SUPPLY}/${name}/type`).trim() === "Battery" && !isDeviceScope(fs, name)) return true;
      } catch {
        /* unreadable supply */
      }
    }
  } catch {
    /* no power_supply dir */
  }
  try {
    return PORTABLE_CHASSIS.has(Number.parseInt(fs.readFile(CHASSIS_TYPE).trim(), 10));
  } catch {
    return false;
  }
}
