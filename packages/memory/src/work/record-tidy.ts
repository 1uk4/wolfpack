/**
 * Duplicate-removal tidy of one work item's Record, as a pure function: text in, text out, the model call injected.
 * No store, no filesystem, no wolf-side state, so the hub can run it inside its graduation preview job.
 * Works for any item kind (the caller decides what graduates).
 *
 * Once-only marker: the id `final-pass:<id>` sits in the `<!-- src:… -->` ids of one Record line. A Record that
 * carries it is `already`, with no model call. Each new line's ids are the union of the ids of the input lines it
 * cites. A `distilled:` id nobody cited goes onto the first kept line of its group. Any other id (an observation
 * id) that no output line carries is a lost id: the original stays (`unchanged`, reason `lost-id`). So does a
 * failed model call, an empty answer, an answer that is not shorter, or a Record over the cap.
 * Never throws, except to pass on a cost-cap refusal (`code: "cost_cap_exceeded"`) from the engine.
 */
import { z } from "zod";
import { WORK_TIDY_SYSTEM, buildWorkTidyPrompt, parseWorkTidyOutput, type Engine } from "@wolfpack/engine";
import { recordOverCap } from "@wolfpack/protocol";
import { extractRecord, RECORD_HEADING } from "../work-log/work-record.js";
import { outcomesText } from "./rollup.js";

export const finalPassId = (itemId: string): string => `final-pass:${itemId}`;

const GROUPS = ["Decisions", "Changes", "Findings", "Problems & fixes"];
/** The label after `·` is always a protocol kind; the `###` heading keeps the group. */
const GROUP_KIND: Record<string, string> = { Decisions: "decision", Changes: "change", Findings: "finding", "Problems & fixes": "problem" };

interface ParsedRecordLine {
  group: string;
  text: string;
  ids: string[];
}

function parseRecord(body: string): ParsedRecordLine[] {
  const rec = (extractRecord(body) ?? "").slice(RECORD_HEADING.length);
  const out: ParsedRecordLine[] = [];
  let group = "Changes";
  for (const raw of rec.split("\n")) {
    const l = raw.trim();
    if (l.startsWith("### ")) {
      group = l.slice(4).trim();
      continue;
    }
    if (!l.startsWith("- ")) continue;
    const m = /<!--\s*src:([^>]*?)\s*-->/.exec(l);
    const ids = m
      ? m[1]!
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const text = l
      .slice(2)
      .replace(/<!--.*?-->/g, "")
      .replace(/^\d\d:\d\d\s+\[[^\]]*\]\s*/, "")
      .trim();
    if (text || ids.length) out.push({ group, text, ids });
  }
  return out;
}

export type TidyRecordResult =
  | { status: "tidied"; /** The full replacement `## Record` section, marker included. */ record: string; before: number; after: number }
  | { status: "skipped" | "already" }
  | { status: "unchanged"; reason: "model-failed" | "not-shorter" | "lost-id" | "too-long"; before: number };

export async function tidyRecord(opts: {
  itemId: string;
  title: string;
  /** The item's whole body (plan and Record). */
  body: string;
  engine: Pick<Engine, "call">;
  /** Plain label for the lines' source (the acting wolf). */
  src: string;
  now?: () => Date;
}): Promise<TidyRecordResult> {
  const input = parseRecord(opts.body);
  if (!input.length) return { status: "skipped" };
  const marker = finalPassId(opts.itemId);
  if (input.some((l) => l.ids.includes(marker))) return { status: "already" };

  const before = input.reduce((n, l) => n + l.text.length, 0);
  let tidy: ReturnType<typeof parseWorkTidyOutput> = [];
  try {
    const prompt = buildWorkTidyPrompt({
      title: opts.title,
      outcomes: outcomesText(opts.body)
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
      lines: input.map((l) => ({ group: l.group, text: l.text })),
    });
    const raw = await opts.engine.call("workTidy", z.object({ lines: z.array(z.unknown()) }), { system: WORK_TIDY_SYSTEM, prompt });
    tidy = parseWorkTidyOutput(JSON.stringify(raw));
  } catch (e) {
    // A refusal by the cost cap is not a failed model call: the caller reports it as the cap (the same code the distill step uses).
    if ((e as { code?: unknown } | undefined)?.code === "cost_cap_exceeded") throw e;
    return { status: "unchanged", reason: "model-failed", before };
  }
  const after = tidy.reduce((n, l) => n + l.text.length, 0);
  if (!tidy.length) return { status: "unchanged", reason: "model-failed", before };
  if (after >= before) return { status: "unchanged", reason: "not-shorter", before };

  const lines = tidy.map((l) => {
    const ids: string[] = [];
    for (const f of l.from) {
      const m = /^l(\d+)$/i.exec(f.trim());
      const src = m ? input[Number(m[1]) - 1] : undefined;
      if (src) for (const id of src.ids) if (!ids.includes(id)) ids.push(id);
    }
    return { group: l.group as string, text: l.text, ids };
  });
  lines[0]!.ids.push(marker);
  const have = new Set(lines.flatMap((l) => l.ids));
  for (const l of input) {
    for (const id of l.ids) {
      if (!id.startsWith("distilled:") || have.has(id)) continue;
      const target = lines.find((x) => x.group === l.group);
      if (target) {
        target.ids.push(id);
        have.add(id);
      }
    }
  }
  for (const l of input) for (const id of l.ids) if (!have.has(id)) return { status: "unchanged", reason: "lost-id", before };

  const hhmm = /T(\d\d:\d\d)/.exec((opts.now?.() ?? new Date()).toISOString())?.[1] ?? "00:00";
  const parts = GROUPS.map((g) => [g, lines.filter((l) => l.group === g)] as const)
    .filter(([, ls]) => ls.length)
    .map(
      ([g, ls]) =>
        `### ${g}\n\n${ls.map((l) => `- ${hhmm} [${opts.src}\u00b7${GROUP_KIND[g] ?? "change"}] ${l.text}${l.ids.length ? ` <!-- src:${l.ids.join(",")} -->` : ""}`).join("\n")}`,
    );
  const record = [RECORD_HEADING, ...parts].join("\n\n");
  if (recordOverCap(record, "feature")) return { status: "unchanged", reason: "too-long", before };
  return { status: "tidied", record, before, after };
}
