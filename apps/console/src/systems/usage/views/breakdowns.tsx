"use client";
import type { UsageStats } from "@wolfpack/client";
import type { CSSProperties } from "react";
import { effectiveWolfColor, wolfColorStyle } from "../../../shared/wolf-color";
import { count, distinctColors, modelRows, projectRows, threadGroups, tokensOf, tokenText, valueOf, wolfRows, type Measure } from "../model/usage-model";
import { Empty } from "./section";

type Groups = UsageStats["groups"];

export function Wolves({ groups, colors, measure }: { groups: Groups; colors: { name: string; color?: string | null }[]; measure: Measure }) {
  if (groups.length === 0) return <Empty />;
  const wolves = wolfRows(groups, measure.of);
  const own = wolves.filter((w) => !w.others).map((w) => effectiveWolfColor(colors.find((c) => c.name === w.key) ?? { name: w.key }));
  const picked = distinctColors(
    own,
    wolves.map((w) => w.costRank),
  );
  // Others is always last, so a wolf's index is its colour's.
  const rows = wolves.map((w, i) => ({
    ...w,
    style: (w.others ? { "--wolf-accent": "var(--muted-foreground)" } : wolfColorStyle(picked[i])) as CSSProperties,
  }));
  const total = rows.reduce((a, r) => a + r.value, 0);
  const lengths = rows.map((r) => (total > 0 ? (r.value / total) * 100 : 0));
  return (
    <div className="us-wolves">
      <div className="us-donut">
        <svg viewBox="0 0 160 160" aria-hidden="true">
          <circle className="us-rail" cx={80} cy={80} r={56} strokeWidth={1} strokeDasharray="2 5" />
          {rows.map((r, i) => {
            const len = Math.max(0, lengths[i]! - (lengths[i]! > 2 ? 0.8 : 0));
            const before = lengths.slice(0, i).reduce((a, b) => a + b, 0);
            return (
              <circle
                key={r.name}
                className="us-slice us-fade"
                style={r.style}
                cx={80}
                cy={80}
                r={68}
                strokeWidth={10}
                pathLength={100}
                strokeDasharray={`${len} ${100 - len}`}
                strokeDashoffset={-before}
                transform="rotate(-90 80 80)"
              />
            );
          })}
        </svg>
        <div className="us-centre">
          <b>{measure.text(total)}</b>
          <span className="hud-lab us-lab">total</span>
        </div>
      </div>
      <ul className="us-list">
        {rows.map((r) => (
          <li key={r.name}>
            <i style={r.style} />
            <span>{r.name}</span>
            <b>{measure.text(r.value)}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

const CELLS = 20;

export function Threads({ groups, measure }: { groups: Groups; measure: Measure }) {
  if (groups.length === 0) return <Empty />;
  const rows = threadGroups(groups, measure.of);
  return (
    <div className="us-meters" style={{ "--us-cols": rows.length } as CSSProperties}>
      {rows.map((t) => (
        <div className={`us-meter us-kind-${t.id}`} key={t.id}>
          <strong>{t.share > 0 && t.share < 0.01 ? "<1" : Math.round(t.share * 100)}%</strong>
          <div className="us-cells" aria-hidden="true">
            {Array.from({ length: CELLS }, (_, i) => {
              const fill = Math.max(0, Math.min(1, t.share * CELLS - i));
              return <i key={i}>{fill > 0 ? <b className="us-fade" style={{ width: `${fill * 100}%`, animationDelay: `${i * 35}ms` }} /> : null}</i>;
            })}
          </div>
          <b>{measure.text(t.value)}</b>
          <span className="hud-lab us-lab">{t.label}</span>
        </div>
      ))}
    </div>
  );
}

export function Projects({ groups, measure }: { groups: Groups; measure: Measure }) {
  if (groups.length === 0) return <Empty />;
  const { rows, scale } = projectRows(groups, measure.of);
  return rows.map((r) => (
    <div className={`us-proj${r.kind === "rest" ? " us-rest" : ""}`} key={r.key}>
      <p>
        <span>{r.name}</span>
        <b>{measure.text(r.value)}</b>
      </p>
      <span className={`us-track${r.value > scale ? " us-cut" : ""}`} aria-hidden="true">
        <i style={{ width: `${scale > 0 ? Math.min(100, (r.value / scale) * 100) : 100}%` }} />
      </span>
    </div>
  ));
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <table>
      <thead>
        <tr>
          {head.map((h) => (
            <th key={h} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r[0]}>
            {r.map((cell, i) => (
              <td key={head[i]}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Models({ groups, measure }: { groups: Groups; measure: Measure }) {
  if (groups.length === 0) return <Empty />;
  const rows = modelRows(groups, measure.of).map((m) => [m.name, count(m.calls), measure.text(m.value)]);
  return <Table head={["Model", "Calls", measure.noun]} rows={rows} />;
}

export function WolfTokens({ groups }: { groups: Groups }) {
  if (groups.length === 0) return null;
  const sorted = [...groups].sort((a, b) => tokensOf(b) - tokensOf(a) || valueOf(b) - valueOf(a));
  const total = sorted.reduce((a, g) => a + tokensOf(g), 0);
  return <Table head={["Wolf", "Tokens"]} rows={[...sorted.map((g) => [g.key, tokenText(tokensOf(g))]), ["Total", tokenText(total)]]} />;
}
