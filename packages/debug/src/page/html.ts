import { type Report, WORDS } from "./model.js";
import { STYLE } from "./style.js";
import { GROUPS, NO_RUN, NO_TIMELINE } from "./text.js";

const LONG = 120;
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, (c) => ENTITIES[c]!);

const list = (items: string[], cls: string) => `<ul class="${cls}">${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`;
const section = (title: string, body: string) => `<section><h2>${esc(title)}</h2>${body}</section>`;
const fold = (summary: string, body: string) => `<details><summary>${esc(summary)}</summary>${body}</details>`;
const value = (v: string) => (v.length > LONG ? `<details class="long"><summary>${esc(v)}</summary>${esc(v)}</details>` : esc(v));
const pairs = (rows: [string, unknown][]) => `<dl>${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${value(String(v))}</dd></div>`).join("")}</dl>`;
const table = <T>(columns: (keyof T & string)[], rows: T[]) =>
  `<table><thead><tr>${columns.map((c) => `<th class="${c}">${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => `<tr>${columns.map((c) => `<td class="${c}" data-label="${c}">${esc(row[c] ?? "")}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;

function conditions(names: string[]) {
  const chips = list(names, "chips");
  return `<div class="wide">${chips}</div><details class="narrow"><summary>${esc(`${names.length} conditions: ${names.join(", ")}`)}</summary>${chips}</details>`;
}

const card = (v: Report["verdicts"][number]) =>
  `<article class="${v.result === "not proven" ? "unproven" : v.result}"><h3><span class="badge">${esc(v.result)}</span> ${esc(v.rule)}</h3>${
    v.size ? `<p class="quiet">at ${esc(v.size)}</p>` : ""
  }${v.why ? `<p><strong>Why:</strong> ${esc(v.why)}</p>` : ""}${v.measured.length ? list(v.measured, "numbers") : '<p class="quiet">Nothing measured.</p>'}</article>`;

function verdicts(report: Report) {
  if (report.refused) return section("Rules not judged", `<p>${esc(report.refused)}</p>`);
  const count = (result: string) => report.verdicts.filter((v) => v.result === result).length;
  const summary = `<p class="summary">${GROUPS.map(([result, title]) => `${esc(title)}: <strong>${count(result)}</strong>`).join(" · ")}</p>`;
  const groups = GROUPS.filter(([result]) => count(result)).map(
    ([result, title]) =>
      `<h2>${esc(title)}</h2>${report.verdicts
        .filter((v) => v.result === result)
        .map(card)
        .join("")}`,
  );
  return `<section>${summary}${groups.join("")}</section>`;
}

function perMessage(report: Report) {
  const messages = report.timelines.flatMap((t) =>
    t.messages.map((m) => {
      const title = `Message ${m.msg}${m.reply ? `, ${m.reply}` : ""}${m.ended ? `, ended ${m.ended}` : ""}`;
      const stages = m.stages.map((s) => ({
        "at ms": s.at,
        stage: s.stage,
        "took ms": s.ms,
        note: [s.route, s.match && `matched by ${s.match}`].filter(Boolean).join(", "),
      }));
      const unsure = m.unsure.length ? `<p class="quiet">Order not proven: ${esc(m.unsure.join(", "))}</p>` : "";
      return fold(`${title} (run ${t.run})`, `${unsure}${table(["at ms", "stage", "took ms", "note"], stages)}`);
    }),
  );
  const lead = '<p class="quiet">at ms counts from the moment the message was sent.</p>';
  return messages.length ? lead + messages.join("") : `<p class="quiet">${esc(NO_TIMELINE)}</p>`;
}

function body(report: Report) {
  if (!report.facts.length) return `<p>${esc(NO_RUN)}</p>`;
  const records = report.records.map((r) =>
    fold(
      `Run ${r.run}: ${r.total} records${r.total > r.rows.length ? `, first ${r.rows.length} shown` : ""}`,
      table(["at", "src", "kind", "name", "ms", "bytes", "more"], r.rows),
    ),
  );
  return [
    section("This run", `${pairs(report.facts)}<h3>Conditions applied</h3>${conditions(report.conditions)}`),
    verdicts(report),
    section("Starting limits", pairs(report.limits)),
    section("Per message", perMessage(report)),
    section("Measurements", table(["src", "name", "kind", "count", "ms", "bytes"], report.measurements)),
    section("Raw records", records.join("")),
  ].join("");
}

export const html = (report: Report) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Preview debug data</title><style>${STYLE}</style></head><body><main><h1>Preview debug data</h1>${WORDS.map(
    (line) => `<p class="quiet">${esc(line)}</p>`,
  ).join("")}${body(report)}</main></body></html>`;
