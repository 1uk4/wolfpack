export const isLoopRunId = (id: string): boolean => /^[^/]+\/loop-/.test(id);

export const loopName = (title: string): string => title.replace(/ · r-[\w-]+$/, "");

export const isFinishedRun = (t: { kind?: string; closed?: boolean } | undefined): boolean => t?.kind === "loop" && t.closed === true;
