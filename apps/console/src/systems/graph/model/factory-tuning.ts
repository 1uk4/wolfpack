// TEMP factory tuning: remove after values are chosen (work-wolfpack-YP16nuz)
/**
 * Temporary live knobs for how the Factory (`fac:`) and its two children weigh in the layout. In memory plus their own localStorage key;
 * NEVER part of the saved graph settings. Defaults reproduce the current layout.
 */
export interface FactoryTuning {
	/** The Factory's weight as a multiple of the median first-level section's weight in its domain (1 = same as a typical section). Scales its charge. */
	weight: number;
	/** Multiplier on the fac → Work Items link length. */
	workLen: number;
	/** Multiplier on the fac → Workspace link length. */
	wsLen: number;
	/** Strength of the force keeping Work Items and Workspace apart (1 = current). */
	apart: number;
	/** Multiplier on the Factory node's charge (repulsion). */
	charge: number;
	/** Multiplier on the charge of the Work Items subtree (how much it shoves the Workspace and everything else). */
	interact: number;
	/** Size the apart gap per child (the larger single rest) instead of the sum of both rests. */
	perChild: boolean;
}

export const FACTORY_TUNING_DEFAULT: FactoryTuning = { weight: 1, workLen: 1, wsLen: 1, apart: 1, charge: 1, interact: 1, perChild: false };
export const FACTORY_TUNING_KEY = "wolfpack.graph.factoryTuning.temp";

export function sanitizeFactoryTuning(input: unknown): FactoryTuning {
	const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
	const num = (k: keyof FactoryTuning, lo: number, hi: number): number => {
		const v = o[k];
		return typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : (FACTORY_TUNING_DEFAULT[k] as number);
	};
	return { weight: num("weight", 0.1, 5), workLen: num("workLen", 0.2, 3), wsLen: num("wsLen", 0.2, 3), apart: num("apart", 0, 5), charge: num("charge", 0, 5), interact: num("interact", 0, 3), perChild: o.perChild === true };
}

let current: FactoryTuning | null = null;
const listeners = new Set<() => void>();

export function getFactoryTuning(): FactoryTuning {
	if (!current) {
		let raw: unknown = null;
		try { raw = JSON.parse(globalThis.localStorage?.getItem(FACTORY_TUNING_KEY) ?? "null"); } catch { /* none saved */ }
		current = sanitizeFactoryTuning(raw);
	}
	return current;
}
export function setFactoryTuning(patch: Partial<FactoryTuning>): void {
	current = sanitizeFactoryTuning({ ...getFactoryTuning(), ...patch });
	try { globalThis.localStorage?.setItem(FACTORY_TUNING_KEY, JSON.stringify(current)); } catch { /* storage off */ }
	for (const l of listeners) l();
}
export function resetFactoryTuning(): void {
	current = FACTORY_TUNING_DEFAULT;
	try { globalThis.localStorage?.removeItem(FACTORY_TUNING_KEY); } catch { /* storage off */ }
	for (const l of listeners) l();
}
export function subscribeFactoryTuning(l: () => void): () => void {
	listeners.add(l);
	return () => { listeners.delete(l); };
}

// Which sliders' targets the canvas should highlight (hover or drag on a slider), and where the readout reads drawn distances from.
let focus = false;
const focusListeners = new Set<() => void>();
export function setFactoryTuningFocus(on: boolean): void {
	if (focus === on) return;
	focus = on;
	for (const l of focusListeners) l();
}
export const getFactoryTuningFocus = (): boolean => focus;
export function subscribeFactoryTuningFocus(l: () => void): () => void {
	focusListeners.add(l);
	return () => { focusListeners.delete(l); };
}
let readoutSource: (() => unknown) | null = null;
export const setFactoryReadoutSource = (fn: (() => unknown) | null): void => { readoutSource = fn; };
export const readFactoryReadout = <T,>(): T | null => (readoutSource ? (readoutSource() as T) : null);
