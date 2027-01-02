// A refused answer in the owner's words, never the server's: they name its routes (work-wolfpack-Kh7qygD).
export const answerCode = (e: unknown): unknown => (e as { code?: unknown } | null)?.code;

export function answerRefusal(e: unknown, fallback: string, conflict = "Already answered"): string {
  const code = answerCode(e);
  if (code === "not_found") return "Already answered";
  if (code === "conflict") return conflict;
  return code === "machine_offline" ? "Computer offline" : fallback;
}
