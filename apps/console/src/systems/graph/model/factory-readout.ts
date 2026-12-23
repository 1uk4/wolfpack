// TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
export interface FactoryDistances {
  work: number | null;
  workspace: number | null;
  domain: number | null;
  sectionMedian: number | null;
}
type P = { id: string; x?: number; y?: number };

/** Drawn distances (world units) from the first Factory to its children and domain, plus the median first-level section → domain distance. */
export function factoryDistances(nodes: ReadonlyArray<P>, edges: ReadonlyArray<{ from: string; to: string }>): FactoryDistances {
  const at = new Map(nodes.map((n) => [n.id, n]));
  const d = (a?: string, b?: string): number | null => {
    const p = a ? at.get(a) : undefined;
    const q = b ? at.get(b) : undefined;
    return p && q ? Math.hypot((p.x ?? 0) - (q.x ?? 0), (p.y ?? 0) - (q.y ?? 0)) : null;
  };
  const fac = nodes.find((n) => n.id.startsWith("fac:"));
  if (!fac) return { work: null, workspace: null, domain: null, sectionMedian: null };
  const dom = fac.id.replace("fac:", "dom:");
  const secs = edges
    .filter((e) => e.from === dom && e.to.startsWith("sec:"))
    .map((e) => d(dom, e.to))
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  const mid = secs.length >> 1;
  const sectionMedian = secs.length ? (secs.length % 2 ? secs[mid]! : (secs[mid - 1]! + secs[mid]!) / 2) : null;
  return { work: d(fac.id, fac.id.replace("fac:", "facw:")), workspace: d(fac.id, fac.id.replace("fac:", "facs:")), domain: d(fac.id, dom), sectionMedian };
}
