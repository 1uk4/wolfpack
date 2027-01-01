export interface SidebarMachine {
  id: string;
  name: string;
  online: boolean;
  updating: boolean;
  wolves: string[];
}

export function groupByMachine<T>(
  machines: readonly SidebarMachine[],
  items: readonly T[],
  wolfOf: (item: T) => string,
): { machine: SidebarMachine | null; items: T[] }[] {
  const groups = [...machines]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
    .map((machine) => ({ machine, items: [] as T[] }));
  const rest: T[] = [];
  for (const item of items) (groups.find((g) => g.machine.wolves.includes(wolfOf(item)))?.items ?? rest).push(item);
  return rest.length > 0 ? [...groups, { machine: null, items: rest }] : groups;
}
