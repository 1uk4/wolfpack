import fs from "node:fs";
import path from "node:path";
import { compareRuns, judgeRuns, parseRun } from "../../../debug/dist/index.js";

export const filesOf = (from) =>
  fs.statSync(from).isDirectory()
    ? fs
        .readdirSync(from)
        .filter((name) => name.endsWith(".jsonl"))
        .sort()
        .map((name) => path.join(from, name))
    : [from];
const runsOf = (paths) => paths.flatMap(filesOf).map((file) => parseRun(fs.readFileSync(file, "utf8")));

const print = (set, side) => {
  if (set.dataSize) console.log(JSON.stringify({ ...(side ? { side } : {}), dataSize: set.dataSize }));
  for (const verdict of set.verdicts) console.log(JSON.stringify({ ...(side ? { side } : {}), ...verdict }));
};

export function printVerdicts(paths, after) {
  if (!after) return judgeRuns(runsOf(paths)).forEach((set) => print(set));
  const compared = compareRuns(runsOf(paths), runsOf(after));
  print(compared.before, "before");
  print(compared.after, "after");
}
