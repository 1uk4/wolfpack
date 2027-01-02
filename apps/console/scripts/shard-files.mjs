// Split the console test files into CI shards by time: longest first onto the lightest shard.
// CLI: node shard-files.mjs <N/M> <file...>  prints this shard's files, one per line.
export function parseShard(spec) {
  const m = /^(\d+)\/(\d+)$/.exec(String(spec).trim());
  if (!m) throw new Error(`bad shard spec "${spec}" (want N/M, e.g. 2/3)`);
  const index = Number(m[1]);
  const total = Number(m[2]);
  if (index < 1 || total < 1 || index > total) throw new Error(`bad shard spec "${spec}": need 1 <= N <= M`);
  return { index, total };
}

const SLOW_SECONDS = {
  "src/systems/pack/views/connections/helper.test.tsx": 46,
  "src/shared/chat-bar/chat-bar.test.tsx": 35,
  "src/systems/pack/views/connections/connections.test.tsx": 21,
  "src/shared/shell/needs-you-section.test.tsx": 20,
  "src/systems/pack/views/pack-machines.test.tsx": 19,
  "src/systems/settings/views/settings-skills.test.tsx": 16,
  "src/shared/shell/sidebar.test.tsx": 16,
  "src/systems/work/views/work-page.test.tsx": 14,
  "src/systems/thread/model/session-restart.integration.test.ts": 10,
  "src/shared/tool-ask/tool-ask-panel.test.tsx": 9,
  "src/systems/pack/views/update-all.test.tsx": 8,
  "src/systems/thread/views/compaction-size.test.tsx": 7,
  "src/shared/ui/markdown/highlighter.test.ts": 7,
  "src/systems/graph/model/graph-persistence.test.ts": 7,
  "src/systems/pack/views/connections/google.test.tsx": 6,
  "src/systems/pack/views/connections/google-add.test.tsx": 6,
};
const OTHER_SECONDS = 0.3;
const seconds = (file) => SLOW_SECONDS[file] ?? OTHER_SECONDS;

export function shardFiles(files, index, total) {
  const shards = Array.from({ length: total }, () => ({ load: 0, files: [] }));
  for (const file of [...files].sort().sort((a, b) => seconds(b) - seconds(a))) {
    const lightest = shards.reduce((a, b) => (b.load < a.load ? b : a));
    lightest.load += seconds(file);
    lightest.files.push(file);
  }
  return shards[index - 1].files.sort();
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [spec, ...files] = process.argv.slice(2);
  const { index, total } = parseShard(spec);
  process.stdout.write(shardFiles(files, index, total).join("\n") + "\n");
}
