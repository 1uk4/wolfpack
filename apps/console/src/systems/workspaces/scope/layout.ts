// Squarified treemap layout: pure, area proportional to value.
export interface Rect<T> {
  item: T;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function layoutTreemap<T>(items: T[], value: (t: T) => number, w: number, h: number): Rect<T>[] {
  const list = items.filter((i) => value(i) > 0).sort((a, b) => value(b) - value(a));
  const total = list.reduce((s, i) => s + value(i), 0);
  if (!total || w <= 0 || h <= 0) return [];
  const scale = (w * h) / total;
  const out: Rect<T>[] = [];
  let x = 0,
    y = 0,
    rw = w,
    rh = h;
  let row: T[] = [];
  const worst = (r: T[], side: number): number => {
    const areas = r.map((i) => value(i) * scale);
    const sum = areas.reduce((a, b) => a + b, 0);
    return Math.max(...areas.map((a) => Math.max((side * side * a) / (sum * sum), (sum * sum) / (side * side * a))));
  };
  const flush = () => {
    if (!row.length) return;
    const sum = row.reduce((s, i) => s + value(i) * scale, 0);
    if (rw >= rh) {
      const cw = sum / rh;
      let cy = y;
      for (const i of row) {
        const ch = (value(i) * scale) / cw;
        out.push({ item: i, x, y: cy, w: cw, h: ch });
        cy += ch;
      }
      x += cw;
      rw -= cw;
    } else {
      const ch = sum / rw;
      let cx = x;
      for (const i of row) {
        const cw = (value(i) * scale) / ch;
        out.push({ item: i, x: cx, y, w: cw, h: ch });
        cx += cw;
      }
      y += ch;
      rh -= ch;
    }
    row = [];
  };
  for (const i of list) {
    const side = Math.min(rw, rh);
    if (row.length && worst([...row, i], side) > worst(row, side)) flush();
    row.push(i);
  }
  flush();
  return out;
}
