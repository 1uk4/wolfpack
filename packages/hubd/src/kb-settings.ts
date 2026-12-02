/**
 * KB settings (design 09 §6, §11) and the curation plan.
 *
 *   storage   <dataDir>/kb-settings.json (hubd's own state next to prefs/, NOT in the KB store): the values the owner changed, as a partial,
 *             written atomically. A missing or unreadable file means "all defaults".
 *   defaults  today's tuning (@wolfpack/engine SWEEP, kb SPLIT_FAT): the stored partial only overrides what the owner set.
 *   readers   the curator reads `effective()` at the start of every tick (merge band, size limit, curator.enabled, knowledge.enabled);
 *             the hub's contribution and graduation routes read knowledge.enabled.
 *
 * `plan()` is read-only and makes no model call: it lists the lane and the next tick's one item.
 */
import { readFile, readdir, stat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { loadModelTable, SWEEP } from "@wolfpack/engine";
import { SPLIT_FAT } from "@wolfpack/kb/librarian";
import { writeFileAtomic } from "@wolfpack/memory";
import {
  validateKbSettings,
  type KbCurationPlan,
  type KbSettingsPatch,
  type KbSettingsValues,
  type KbSettingsView,
} from "@wolfpack/protocol";
import { HubError } from "./errors.js";

/** Today's tuning as settings. sizeLimit is the sweep's merge-target guard (2 x the body cap). */
export function kbSettingsDefaults(): KbSettingsValues {
  return {
    curator: { enabled: true },
    merge: {
      low: SWEEP.mergeLow,
      high: SWEEP.mergeHigh,
      margin: SWEEP.mergeMargin,
      nearMiss: SWEEP.nearMissScore,
      candidates: SWEEP.mergeCandidates,
      sizeLimit: SPLIT_FAT.oversizedThreshold * 2,
    },
    rebuild: { auto: false },
    knowledge: { enabled: true },
  };
}

export interface KbSettingsStore {
  /** The effective values: defaults overridden by what the owner stored. Cheap: cached, reread only after a change. */
  effective(): KbSettingsValues;
  view(): KbSettingsView;
  /** Merge a partial, validate the result (400 `invalid_request`), persist atomically; returns the new view. */
  patch(p: KbSettingsPatch): Promise<KbSettingsView>;
  /** Read the file once at startup (async); effective() is synchronous after it. */
  load(): Promise<void>;
  plan(laneRoot: string, o: { curatorOn: boolean }): Promise<KbCurationPlan>;
}

function merged(base: KbSettingsValues, p: KbSettingsPatch): KbSettingsValues {
  return {
    curator: { ...base.curator, ...p.curator },
    merge: { ...base.merge, ...p.merge },
    rebuild: { ...base.rebuild, ...p.rebuild },
    knowledge: { ...base.knowledge, ...p.knowledge },
  };
}

export function createKbSettingsStore(dataDir: string, o: { modelsFile?: string } = {}): KbSettingsStore {
  const file = join(dataDir, "kb-settings.json");
  let stored: KbSettingsPatch = {};
  let cache: KbSettingsValues = kbSettingsDefaults();

  const recompute = () => {
    const next = merged(kbSettingsDefaults(), stored);
    cache = validateKbSettings(next) ? kbSettingsDefaults() : next; // a hand-edited bad file falls back to the defaults
  };

  const models = (): Record<string, string> => {
    try {
      const t = loadModelTable(o.modelsFile ? { file: o.modelsFile } : {}).table;
      return Object.fromEntries(Object.entries(t.tiers).map(([tier, v]) => [tier, v.model]));
    } catch {
      return {};
    }
  };

  const view = (): KbSettingsView => ({
    settings: cache,
    defaults: kbSettingsDefaults(),
    rules: {
      splitAt: { oversizedChars: SPLIT_FAT.oversizedThreshold, shardDivisor: SPLIT_FAT.shardSizeDivisor, maxShards: SPLIT_FAT.maxShards },
      models: models(),
    },
  });

  return {
    effective: () => cache,
    view,
    async load() {
      try {
        const raw = JSON.parse(await readFile(file, "utf8")) as KbSettingsPatch;
        stored = raw && typeof raw === "object" ? raw : {};
      } catch {
        stored = {};
      }
      recompute();
    },
    async patch(p) {
      const next = merged(cache, p);
      const bad = validateKbSettings(next);
      if (bad) throw new HubError("invalid_request", bad);
      stored = merged(kbSettingsDefaults(), { ...stored, ...p, curator: { ...stored.curator, ...p.curator }, merge: { ...stored.merge, ...p.merge }, rebuild: { ...stored.rebuild, ...p.rebuild }, knowledge: { ...stored.knowledge, ...p.knowledge } }) as KbSettingsPatch;
      await mkdir(dataDir, { recursive: true });
      await writeFileAtomic(file, JSON.stringify(stored));
      cache = next;
      return view();
    },
    async plan(laneRoot, { curatorOn }) {
      const items: Array<{ wolf: string; file: string; bytes: number; mtimeMs: number }> = [];
      for (const wolf of await readdir(laneRoot).catch(() => [] as string[])) {
        if (wolf.startsWith("_") || wolf.startsWith(".")) continue;
        for (const f of await readdir(join(laneRoot, wolf)).catch(() => [] as string[])) {
          if (!f.endsWith(".md")) continue;
          const st = await stat(join(laneRoot, wolf, f)).catch(() => undefined);
          if (st?.isFile()) items.push({ wolf, file: f, bytes: st.size, mtimeMs: st.mtimeMs });
        }
      }
      items.sort((a, b) => a.mtimeMs - b.mtimeMs || a.file.localeCompare(b.file)); // oldest first, like the sweep
      const next = items.slice(0, 1).map(({ wolf, file: f, bytes }) => ({ wolf, file: f, bytes }));
      const take = next.length;
      return {
        curatorRuns: curatorOn && cache.curator.enabled && cache.knowledge.enabled,
        knowledgeEnabled: cache.knowledge.enabled,
        queued: items.length,
        next,
        estimate: { embeddings: take, modelCallsMin: take, modelCallsMax: take * 3 },
      };
    },
  };
}
