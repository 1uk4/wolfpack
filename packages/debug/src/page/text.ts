import { type Report, WORDS } from "./model.js";

export const GROUPS = [
  ["fail", "Failed"],
  ["not proven", "Not proven"],
  ["pass", "Passed"],
] as const;

export const NO_RUN = "No records yet: open the console of this preview, then reload.";
export const NO_TIMELINE = "No timeline: it needs the hub's and the wolf's records, which only the throwaway stack writes, and a message sent.";

export function text(report: Report): string {
  const out = ["# Preview debug data", ...WORDS];
  if (!report.facts.length) return [...out, "", NO_RUN, ""].join("\n");
  const section = (title: string, lines: string[]) => out.push("", `## ${title}`, ...lines);
  section(
    "Runs",
    report.facts.map(([k, v]) => `${k}: ${v}`),
  );
  section(
    "Conditions applied",
    report.conditions.map((c) => `- ${c}`),
  );
  if (report.refused) section("Rules not judged", [report.refused]);
  for (const [result, title] of GROUPS) {
    const found = report.verdicts.filter((v) => v.result === result);
    section(
      `${title} (${found.length})`,
      found.flatMap((v) => [`- ${v.rule}${v.size ? ` at ${v.size}` : ""}`, ...(v.why ? [`  why: ${v.why}`] : []), ...v.measured.map((m) => `  ${m}`)]),
    );
  }
  section(
    "Starting limits",
    report.limits.map(([k, v]) => `${k}: ${v}`),
  );
  section(
    "Per message",
    report.timelines.every((t) => !t.messages.length)
      ? [NO_TIMELINE]
      : report.timelines.flatMap((t) =>
          t.messages.flatMap((m) => [
            `run ${t.run}, message ${m.msg}${m.reply ? `, ${m.reply}` : ""}${m.ended ? `, ended ${m.ended}` : ""}${m.unsure.length ? `, order not proven: ${m.unsure.join(" ")}` : ""}`,
            ...m.stages.map((s) => `  ${s.at} ms ${s.stage}${s.ms === undefined ? "" : ` (${s.ms} ms)`}`),
          ]),
        ),
  );
  section(
    "Measurements",
    report.measurements.map((m) => `${m.src} ${m.name} (${m.kind}): ${m.count}${m.ms ? `, ms ${m.ms}` : ""}${m.bytes ? `, bytes ${m.bytes}` : ""}`),
  );
  section("Records", [`${report.records.reduce((n, r) => n + r.total, 0)} records, one JSON line each in the run file (a preview serves it at /__debug/run).`]);
  return `${out.join("\n")}\n`;
}
