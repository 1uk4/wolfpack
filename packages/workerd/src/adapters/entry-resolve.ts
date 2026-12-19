import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface EntryResolveDeps {
  env?: NodeJS.ProcessEnv;
  /** Directory of the running module (src/ or dist/ subdir, or the bundle dir). */
  here?: string;
  /** argv[1]: the bundle that is running (workerd.mjs). */
  argv1?: string | undefined;
  exists?: (p: string) => boolean;
}

export interface EntrySpec {
  explicit?: string | undefined;
  envVar: string;
  /** Bundle-relative candidates, tried beside the running bundle (here and dirname(argv1)). */
  beside: string;
  /** Absolute installed paths, tried in order. */
  installed: string[];
  /** Repo layout candidates relative to a `packages` dir or its parent, e.g. "hubd/dist/cli.js". */
  repo: string;
}

/** explicit, then env var, then beside the bundle, then installed paths, then the repo dist; undefined when none exists. */
export function resolveEntry(spec: EntrySpec, deps: EntryResolveDeps = {}): string | undefined {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const here = deps.here ?? dirname(fileURLToPath(import.meta.url));
  const argv1 = "argv1" in deps ? deps.argv1 : process.argv[1];
  if (spec.explicit) return spec.explicit;
  const fromEnv = env[spec.envVar];
  if (fromEnv) return fromEnv;
  const dirs = [here, ...(argv1 ? [dirname(argv1)] : [])];
  for (const d of dirs) {
    const p = join(d, spec.beside);
    if (exists(p)) return p;
  }
  for (const p of spec.installed) if (exists(p)) return p;
  // packages/workerd/{src,dist}/<layer>/x -> the packages dir is 3 levels up from here
  let dir = here;
  for (let i = 0; i < 5; i++, dir = dirname(dir)) {
    for (const p of [join(dir, spec.repo), join(dir, "packages", spec.repo)]) if (exists(p)) return p;
  }
  return undefined;
}
