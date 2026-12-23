import type { KnowledgeAdapter } from "./adapter.js";
import type { EngineConfig } from "../../config/engine-config.js";

export type AdapterFactory = (config: EngineConfig) => KnowledgeAdapter;

// Kept on globalThis: wolfd and the memory extension are separate bundles that each carry their own copy of this
// module, and an adapter a plug-in registers in wolfd must resolve in the extension's engine steps too.
const KEY = Symbol.for("wolfpack.engine.adapterRegistry");
const registry = ((globalThis as any)[KEY] ??= new Map<string, AdapterFactory>()) as Map<string, AdapterFactory>;

/** Register an engine adapter under a provider id. A second registration of the same id is an error. */
export function registerAdapter(id: string, factory: AdapterFactory): void {
  if (registry.has(id)) throw new Error(`engine adapter "${id}" is already registered`);
  registry.set(id, factory);
}
/** Built-ins register in every bundle that carries this module; the first one wins and later ones are no-ops. */
export function registerBuiltInAdapter(id: string, factory: AdapterFactory): void {
  if (!registry.has(id)) registry.set(id, factory);
}
export const adapterFactory = (id: string): AdapterFactory | undefined => registry.get(id);
export const adapterIds = (): string[] => [...registry.keys()];
export const hasAdapter = (id: string): boolean => registry.has(id);

// Optional warm-up per provider id: loads what the first call would otherwise load (an SDK, a model). Same sharing as the adapters.
export type WarmFn = () => Promise<void>;
const WARM_KEY = Symbol.for("wolfpack.engine.warmRegistry");
const warmers = ((globalThis as any)[WARM_KEY] ??= new Map<string, WarmFn>()) as Map<string, WarmFn>;
/** Register a warm-up under a provider id. A second registration of the same id is an error (a plug-in cannot replace a warm-up). */
export function registerWarm(id: string, fn: WarmFn): void {
  if (warmers.has(id)) throw new Error(`warm-up for "${id}" is already registered`);
  warmers.set(id, fn);
}
/** Built-ins register in every bundle that carries this module; the first one wins and later ones are no-ops. */
export function registerBuiltInWarm(id: string, fn: WarmFn): void {
  if (!warmers.has(id)) warmers.set(id, fn);
}
/** Rollback helpers for a plug-in load that failed midway. */
export const unregisterAdapter = (id: string): void => void registry.delete(id);
export const unregisterWarm = (id: string): void => void warmers.delete(id);
/** The warm-up of the provider `id`, or undefined when it has none. */
export const warmFor = (id: string): WarmFn | undefined => warmers.get(id);
