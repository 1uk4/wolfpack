"use client";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { QueryShape } from "../../../shared/query/hooks";
import { LoadingState } from "../../../shared/ui/states";
import { limitProviders, readText, resetText, stateOf, type Limit, type LimitProvider } from "../model/usage-model";
import { useCountUp } from "./motion";

const NOTE = "Value is an estimate at API prices, not a bill. Some work has no project.";
const pct = (u: number | null) => (u === null ? "—" : `${Math.round(u)}%`);
const WAITING = "Waiting for a new reading";
const describe = (p: LimitProvider, l: Limit) =>
  `${p.name} ${l.label}: ${l.used === null ? (l.justReset ? `just reset, ${WAITING.toLowerCase()}` : "not available") : `${Math.round(l.used)} percent used, ${stateOf(l.used).word}${l.passed === null ? "" : `, ${Math.round(l.passed)} percent of time passed`}`}`;

function Tick({ c, r1, r2, turn, width, className }: { c: number; r1: number; r2: number; turn: number; width: number; className: string }) {
  const a = turn * 2 * Math.PI - Math.PI / 2;
  const round = (n: number) => Math.round(n * 100) / 100;
  return (
    <line
      x1={round(c + r1 * Math.cos(a))}
      y1={round(c + r1 * Math.sin(a))}
      x2={round(c + r2 * Math.cos(a))}
      y2={round(c + r2 * Math.sin(a))}
      strokeWidth={width}
      className={className}
    />
  );
}

function Arc({ c, r, width, used, glow }: { c: number; r: number; width: number; used: number | null; glow?: boolean }) {
  const [swept, setSwept] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSwept(true), 60);
    return () => clearTimeout(t);
  }, []);
  if (!used) return null;
  const len = swept ? used : 0;
  return (
    <circle
      className={`us-arc${glow ? " us-glow" : ""}`}
      cx={c}
      cy={c}
      r={r}
      strokeWidth={width}
      pathLength={100}
      strokeDasharray={`${len} ${100 - len}`}
      transform={`rotate(-90 ${c} ${c})`}
    />
  );
}

function Ring({ p, l }: { p: LimitProvider; l: Limit }) {
  return (
    <div className={`us-ring us-${stateOf(l.used).id}`} role="img" aria-label={describe(p, l)}>
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <circle className="us-rail" cx={32} cy={32} r={27} strokeWidth={4} strokeDasharray={l.used === null ? "3 4" : undefined} />
        <Arc c={32} r={27} width={4} used={l.used} />
        {l.passed === null ? null : <Tick c={32} r1={22} r2={32} turn={l.passed / 100} width={2} className="us-now" />}
      </svg>
      <span className="us-centre">{pct(l.used)}</span>
    </div>
  );
}

function Badge({ used, justReset }: { used: number | null; justReset?: boolean }) {
  const { id, word } = stateOf(used, justReset);
  return <span className={`us-state us-${id}`}>{word}</span>;
}

function Dial({ p, l }: { p: LimitProvider; l: Limit }) {
  const shown = useCountUp(l.used ?? 0);
  const passed = l.passed === null ? 0 : l.passed / 100;
  return (
    <div className={`us-dial us-${stateOf(l.used).id}`} role="img" aria-label={describe(p, l)}>
      <svg viewBox="0 0 240 240" aria-hidden="true">
        {Array.from({ length: 84 }, (_, i) => (
          <Tick
            key={i}
            c={120}
            r1={106}
            r2={i % 12 === 0 ? 118 : 113}
            turn={i / 84}
            width={1.4}
            className={(i + 0.5) / 84 <= passed ? "us-tick us-past" : "us-tick"}
          />
        ))}
        {l.passed === null ? null : <Tick c={120} r1={102} r2={122} turn={passed} width={2.5} className="us-now" />}
        <circle className="us-rail" cx={120} cy={120} r={94} strokeWidth={8} />
        <circle className="us-rail" cx={120} cy={120} r={82} strokeWidth={1} strokeDasharray="2 5" />
        <Arc c={120} r={94} width={8} used={l.used} glow />
      </svg>
      <div className="us-centre" aria-hidden="true">
        <p className="us-pct">
          {l.used === null ? (
            "—"
          ) : (
            <>
              {Math.round(shown)}
              <small>%</small>
            </>
          )}
        </p>
        <p className="hud-lab us-lab">{l.used === null ? stateOf(l.used, l.justReset).word : `of ${l.label.toLowerCase()} plan`}</p>
      </div>
    </div>
  );
}

function Hero({ p, now }: { p: LimitProvider; now: Date }) {
  const [top, ...rest] = p.limits;
  const reset = resetText(top!.resetsAt, now);
  const { id } = stateOf(top!.used);
  return (
    <div className={`us-gauges us-${id}`}>
      <Dial p={p} l={top!} />
      <div className="us-reset">
        <div>
          <p className="hud-lab us-lab">
            {p.name}
            {p.plan ? ` · ${p.plan}` : ""}
          </p>
          {reset ? (
            <>
              <p className="us-when">Resets {reset.at}</p>
              <p className="hud-lab us-lab">{reset.left} left</p>
            </>
          ) : null}
          {top!.justReset ? <p className="hud-lab us-lab">{WAITING}</p> : null}
        </div>
        {id === "ok" ? null : <Badge used={top!.used} justReset={top!.justReset} />}
        <p className="us-legend">
          <span>
            <i className="us-key-used" />
            Used {pct(top!.used)}
          </span>
          {top!.passed === null ? null : (
            <span>
              <i className="us-key-time" />
              Time {Math.round(top!.passed)}%
            </span>
          )}
        </p>
      </div>
      <div className="us-side">
        {rest.map((l) => (
          <div className="us-mini" key={l.id}>
            <Ring p={p} l={l} />
            <span className="hud-lab us-lab">{l.label}</span>
            {stateOf(l.used).id === "ok" ? null : <Badge used={l.used} justReset={l.justReset} />}
          </div>
        ))}
        <p className="hud-lab us-lab">Read {readText(p.readAt)}</p>
      </div>
    </div>
  );
}

function Card({ p, now, first }: { p: LimitProvider; now: Date; first: boolean }) {
  const [top, ...rest] = p.limits;
  const reset = top ? resetText(top.resetsAt, now) : null;
  return (
    <article className={`us-prov us-${stateOf(top?.used ?? null).id}${first && top ? " us-first" : ""}`}>
      <h3>
        <span>{p.name}</span>
        {p.plan ? <span className="hud-lab us-lab">{p.plan}</span> : null}
      </h3>
      {top ? (
        <>
          <div className="us-lim">
            <Ring p={p} l={top} />
            <p>
              <b>{top.label}</b>
              <span>{reset ? `Resets ${reset.at} · ${reset.left}` : top.justReset ? WAITING : ""}</span>
            </p>
            <Badge used={top.used} justReset={top.justReset} />
          </div>
          {rest.map((l) => {
            const r = resetText(l.resetsAt, now);
            return (
              <p className="us-sub" key={l.id}>
                <span>
                  {l.label}
                  {r ? ` · ${r.at}` : l.justReset ? ` · ${WAITING.toLowerCase()}` : ""}
                </span>
                <b>{pct(l.used)}</b>
                {stateOf(l.used).id === "ok" ? null : <Badge used={l.used} justReset={l.justReset} />}
              </p>
            );
          })}
        </>
      ) : (
        <Badge used={null} />
      )}
    </article>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="hud-corners us-panel us-wide us-hero" aria-label="Plan limits">
      <header>
        <h2 className="hud-lab us-lab">Plan limits</h2>
        <button type="button" className="us-info" aria-label="About these numbers" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span aria-hidden="true">i</span>
        </button>
      </header>
      {open ? <p className="us-note">{NOTE}</p> : null}
      {children}
    </section>
  );
}

/** No section at all when no provider is connected. */
export function PlanLimits({ q, now }: { q: QueryShape<{ entries: Parameters<typeof limitProviders>[0] }>; now: Date }) {
  if (!q.data) {
    return (
      <Frame>
        {q.error ? (
          <div className="us-failed" role="alert">
            <Badge used={null} />
            <button type="button" className="us-retry" onClick={() => void q.refresh()}>
              Retry
            </button>
          </div>
        ) : (
          <LoadingState label="Loading plan limits" inline />
        )}
      </Frame>
    );
  }
  const list = limitProviders(q.data.entries, now);
  if (list.length === 0) return null;
  const [only] = list;
  return (
    <Frame>
      {list.length === 1 && only!.limits.length > 0 ? (
        <Hero p={only!} now={now} />
      ) : (
        <div className="us-many" style={{ "--us-cols": list.length === 2 || list.length === 4 ? 2 : Math.min(3, list.length) } as CSSProperties}>
          {list.map((p, i) => (
            <Card key={p.key} p={p} now={now} first={i === 0} />
          ))}
        </div>
      )}
    </Frame>
  );
}
