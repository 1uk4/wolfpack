export interface Attention {
  needsYou: number;
  failed: number;
  errored: number;
  offline: number;
}

const NONE: Attention = { needsYou: 0, failed: 0, errored: 0, offline: 0 };

export const sumAttention = (list: readonly Partial<Attention>[]): Attention =>
  list.reduce<Attention>(
    (a, b) => ({
      needsYou: a.needsYou + (b.needsYou ?? 0),
      failed: a.failed + (b.failed ?? 0),
      errored: a.errored + (b.errored ?? 0),
      offline: a.offline + (b.offline ?? 0),
    }),
    NONE,
  );

export const hasAttention = (a: Attention | undefined): boolean => a !== undefined && a.needsYou + a.failed + a.errored + a.offline > 0;
