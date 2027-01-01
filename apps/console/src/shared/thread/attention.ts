export interface Attention {
  needsYou: number;
  failed: number;
  offline: number;
}

export const sumAttention = (list: readonly Partial<Attention>[]): Attention =>
  list.reduce<Attention>((a, b) => ({ needsYou: a.needsYou + (b.needsYou ?? 0), failed: a.failed + (b.failed ?? 0), offline: a.offline + (b.offline ?? 0) }), {
    needsYou: 0,
    failed: 0,
    offline: 0,
  });

export const hasAttention = (a: Attention | undefined): boolean => a !== undefined && a.needsYou + a.failed + a.offline > 0;
