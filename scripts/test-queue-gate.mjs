/**
 * Gate for vitest runs started outside the shared test queue.
 * Returns an error message when the env is an agent shell that did not come through `wolfpack run test`
 * (which sets WOLFPACK_TEST_QUEUED=1); undefined otherwise. Same agent rule as isAgentRun in
 * packages/devtools/src/test-runner.ts, kept here so the root config needs no built package.
 */
export function queueGateError(env) {
  if (env.WOLFPACK_TEST_BYPASS) return undefined;
  const agent = env.WOLFPACK_AGENT_RUN === "1" || Boolean(env.PI_SUBAGENT_AGENT);
  if (!agent || env.WOLFPACK_TEST_QUEUED === "1") return undefined;
  return "vitest outside the test queue is refused for agents; run: wolfpack run test -- run <files> (name *.integration.test.ts files to run slow tests). CI and the owner's shell are unaffected; WOLFPACK_TEST_BYPASS=1 overrides.";
}
