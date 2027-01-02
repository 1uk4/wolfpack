import path from "node:path";
import { kinds } from "./index.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../../../..");

const contextOf = (wolfDir) => ({ root: ROOT, wolfDir, den: `${wolfDir}/den`, now: Math.floor(Date.now() / 86_400_000) * 86_400_000 });

async function timed(seconds, name, run) {
  const from = Date.now();
  await run();
  seconds[name] = Math.round((Date.now() - from) / 100) / 10;
  console.log(`made-up data: ${name} built in ${seconds[name]} s`);
}

export async function seedData(wolfDir, size) {
  const seconds = {};
  const ctx = contextOf(wolfDir);
  for (const kind of kinds) if (kind.seed) await timed(seconds, kind.name, () => kind.seed(ctx, kind.sizes[size]));
  return seconds;
}

export async function buildData(stack, size, seconds) {
  const { api, wolfd } = stack;
  const graph = async () => (await api("GET", "/v1/kb/graph?archivedWork=1")).nodes;
  const ctx = { ...contextOf(`${stack.dir}/wolves/w1`), api, wolfd, graph };
  for (const kind of kinds) if (kind.build) await timed(seconds, kind.name, () => kind.build(ctx, kind.sizes[size]));
  const dataSize = {};
  for (const kind of kinds) Object.assign(dataSize, await kind.read(ctx));
  return { dataSize, seconds };
}
