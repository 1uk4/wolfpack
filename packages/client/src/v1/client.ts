import { V1Core, type CallArgs, type V1ClientOptions } from "./request.js";
import { ops, type Op } from "./ops.js";

type Rest<A> = [A] extends [void] ? [args?: void, opts?: { signal?: AbortSignal }] : void extends A ? [args?: Exclude<A, void>, opts?: { signal?: AbortSignal }] : [args: A, opts?: { signal?: AbortSignal }];
type Bound<O> = O extends Op<infer A, infer R> ? (O extends { kind: "sse" } ? never : (...a: Rest<A>) => Promise<R>) : never;
type Streamed<O> = O extends Op<infer A, infer R> ? (...a: Rest<A>) => AsyncGenerator<R> : never;

type Api<T> = { [NS in keyof T]: { [K in keyof T[NS]]: T[NS][K] extends { kind: "sse" } ? Streamed<T[NS][K]> : Bound<T[NS][K]> } };
export type V1Api = Api<typeof ops>;

/** Typed /v1 client: `client.work.list({query})`, `client.threads.get({path: {id}})`. One method per route, see ops.ts. */
export function createV1Client(opts: V1ClientOptions): V1Api {
  const core = new V1Core(opts);
  const api: Record<string, Record<string, unknown>> = {};
  for (const [ns, group] of Object.entries(ops)) {
    api[ns] = {};
    for (const [name, o] of Object.entries(group as Record<string, Op<unknown, unknown>>)) {
      api[ns]![name] = o.kind === "sse"
        ? async function* (args?: CallArgs, extra?: { signal?: AbortSignal }) {
            for await (const f of core.frames(o.method, o.path, { ...args, ...extra })) {
              if (f.data !== "[DONE]") yield JSON.parse(f.data);
            }
          }
        : (args?: CallArgs, extra?: { signal?: AbortSignal }) => core.call(o.method, o.path, { ...args, ...extra });
    }
  }
  return api as unknown as V1Api;
}
