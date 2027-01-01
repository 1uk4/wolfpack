export const isLoopRunId = (id: string): boolean => /^[^/]+\/loop-/.test(id);

export const loopName = (title: string): string => title.replace(/ · r-[\w-]+$/, "");

export const isFinishedRun = (t: { kind?: string; closed?: boolean } | undefined): boolean => t?.kind === "loop" && t.closed === true;

export function loopOfRunThread(threadId: string, loops: readonly { id: string; wolf: string | null }[]): string | undefined {
  const matches = loops.filter((l) => threadId.startsWith(`${l.wolf}/loop-${l.id}-`));
  return matches.sort((a, b) => b.id.length - a.id.length)[0]?.id;
}
