# Plugin system design

Status: **Draft for owner review** · Feature: work-wolfpack-RGaz2E8 · Related: work-wolfpack-66JSDus (provider plug-ins), work-wolfpack-dcyQcRG (Claude bridge), work-wolfpack-X81Bly4 (GitHub), work-wolfpack-TfnlGbl (docs tree)

Nothing here is built yet, except where marked "built". Section 13 lists the tasks to create once this is approved. Decisions the owner has already made are stated as facts. Open questions are in section 12.

## 1. Goals and non-goals

**Goals**
- A third party (friends and early users first) can add providers, tools and console panels to a wolf without touching the monorepo.
- One small, documented, semver-versioned package, `@wolfpack/plugin-sdk` (MIT), is the only thing a plugin imports.
- The built-in memory, subagents, ask and visual-tools extensions become first-party plugins. They are bundled, on by default, individually disableable, and work offline on first run.
- Works on a Mac with no server. Also works on any host that runs wolfd, including a remote server, installed per machine.
- Upkeep that keeps the SDK honest: golden API-surface test, contract tests for first-party plugins, changelog, deprecation window.

**Non-goals (v1)**
- Sandboxing or isolation. Plugins run in-process with full Node access. Permissions are declared and shown, not enforced.
- Channels and sources as extension points (section 4.6).
- Plugin-supplied React or iframes in the console.
- A registry or marketplace. Install is from npm by name or from a local folder.
- Cross-machine install sync. Each host runs `wolfpack plugin add`.

## 2. What exists today (the base we extend)

| Piece | Where | Behaviour |
|---|---|---|
| Provider plug-ins | `packages/engine/src/plugins/load.ts` | Folder `<pluginsDir>/<id>/`. Manifest is the `wolfpack` field of `package.json`: `apiVersion`, `entry`, `requiredEnv`, `optionalEnv`, `providers`, `engineProviders`. Loads only if listed in wolf.yaml `plugins:`. `PLUGIN_API_VERSION = 1`. Any failure of an enabled plug-in throws. |
| Plug-in dir | `pluginsDir()` | `$WOLFPACK_PLUGINS_DIR` or `<packStateDir>/plugins`. This is already per machine. |
| Confinement | `loadOne` | The real folder and real entry must stay inside the plug-ins dir. Symlinks out are refused. |
| Extension API | `packages/engine/src/extension/index.ts` (`@wolfpack/engine/extension`) | `defineExtension`, `defineTool`, `section`, `Hooks`, `Section`, `ExtensionContext`, `ExtensionLifecycle`. It also carries `SweepManager` and `ModelTable` from `@wolfpack/engine`. |
| Extension loader | `packages/wolfd/src/loader.ts` | Loads `<wolfDen>/extensions/<name>/index.js`, with aliases `memory` → `wolfpack-memory` and others. A load error goes to `failed[]`. `wolfd/run.ts:loadConfiguredExtensions` throws on a broken one and only warns on a missing one. |
| Built-in wiring | `packages/wolfd/src/wolfd/run.ts` | Ask (`extensions/ask.ts`, `createAskExtension`) and subagents (`wolfd/subagent-tools.ts`, `createSubagentExtension`) are always installed, not config-gated. Memory comes through the extension loader (wolf.yaml `extensions: [memory]`). |
| Enable lists | `packages/wolfd/src/config.ts` | `extensions?: string[]` and `plugins?: string[]`, validated as string lists. |
| Console | `apps/console/components/pack/*` (Pack panel) and `components/viewer/registry.tsx` | The Pack panel hosts settings sections. The viewer has a kind-to-renderer registry used by `show_view`. |

### 2.1 Plan limits hook (built)

A provider plug-in may export `limits` to report how much of its plan is used. It is optional and `apiVersion` stays 1.

```ts
limits?(ctx: { env: Record<string, string> }): Promise<LimitReading[]>;
limitsProvider?: { provider: string; providerLabel: string };

interface LimitReading {
  provider: string;
  providerLabel: string;
  account?: string; // opaque id that tells two accounts apart
  plan: string | null;
  status: "ok" | "unavailable";
  readAt: string; // ISO time of the reading
  limits: Array<{
    id: string;
    label: string;
    usedPercent: number | null; // 0 to 100
    startsAt: string | null; // ISO
    resetsAt: string | null; // ISO
  }>;
}
```

- `ctx.env` is the same narrowed env the plug-in's other exports get.
- `account` must be opaque (an internal id or a hash), never an email or a name. A value with `@` makes the result invalid.
- When the provider cannot say, answer `status: "unavailable"` (or `null` for the one unknown field). Do not guess or estimate.
- A plug-in with nothing to report returns `[]`.
- The host calls every hook in parallel, each with a 20 s timeout; a later answer is ignored. A call still running is not repeated; after 5 minutes it is abandoned and the next read calls the hook again.
- A hook that throws, times out or returns invalid data gives one `unavailable` reading under `limitsProvider`, or, when the plug-in declares none, with the plug-in id as `provider` and its label as `providerLabel`. Declare `limitsProvider` with the same `provider` and `providerLabel` the good readings carry, or a failure shows as a second provider. An invalid declaration stops the plug-in loading. Other plug-ins are not affected. The log names the plug-in and the reason, never the returned data or the error text.

The schema is `LimitReadingSchema` in `@wolfpack/protocol`; the host reads all hooks with `readPluginLimits()` from `@wolfpack/engine/plugins`, in a process that loaded the plug-ins.

Two loaders and two enable lists exist today (`extensions:` and `plugins:`). This design merges them behind one manifest and one enable list (sections 5 and 7).

## 3. Package shape and manifest

A plugin is an npm package or a local folder. The manifest stays the `wolfpack` field in `package.json` (no `wolfpack.plugin.json`). The schema extends the existing one:

```jsonc
{
  "name": "wolfpack-plugin-github",
  "version": "0.2.0",
  "type": "module",
  "peerDependencies": { "@wolfpack/plugin-sdk": "^1.0.0" },
  "wolfpack": {
    "id": "github",
    "title": "GitHub",
    "description": "PRs, issues and CI status as tools.",
    "entry": "./dist/index.js",
    "provides": {
      "tools": ["github_pr", "github_issue", "github_ci"],
      "providers": [],
      "engineProviders": [],
      "panels": ["github-prs"]
    },
    "permissions": {
      "network": ["api.github.com"],
      "env": { "required": ["GITHUB_TOKEN"], "optional": [] },
      "fs": "none",
      "exec": false,
      "reads": ["conversation"]
    }
  }
}
```

Rules:
- `id` is the folder name and the wolf.yaml key. It matches the existing `ID_RE` (`/^[a-z0-9][a-z0-9._-]*$/`) and must be unique.
- `entry` defaults to `./dist/index.js`, as today.
- `provides` is the list of names the plugin registers. The loader checks that the module registers exactly these. A mismatch is a load error, as the existing "declares providers but no createProvider" check is today. The clash checks against `hasProviderFactory` and `LOOKUP_MODELS` remain. Tool names are checked against core tool names too.
- `permissions` is declarative and shown on the consent screen. Values:
  - `network`: list of hostnames, or `"any"`, or `"none"`.
  - `env`: `required` and `optional` lists. This replaces top-level `requiredEnv` and `optionalEnv`. The loader keeps today's env narrowing: the plugin's factories receive only the declared variables.
  - `fs`: `"none" | "den" | "workspace" | "any"`.
  - `exec`: boolean, true if the plugin spawns processes.
  - `reads`: host data it reads (`"conversation"`, `"memory"`, `"kb"`).
- Permissions are not enforced. Only the env narrowing is real, because the host controls what it passes. The consent screen says so (section 8).
- The SDK range is the standard `peerDependencies["@wolfpack/plugin-sdk"]`, see section 9.

## 4. SDK package (`@wolfpack/plugin-sdk`)

- New package `packages/plugin-sdk`, MIT licence, with its own `LICENSE` file.
- Curated from `packages/engine/src/extension/index.ts` (`@wolfpack/engine/extension`): types and a few identity helpers (`definePlugin`, `defineTool`, `section`). No runtime logic. No imports from `@wolfpack/*` or `@earendil-works/*`.
- The harness has an adapter layer, `packages/wolfd/src/plugins.ts` (the former `plugin-host/` directory is since removed), that converts SDK types to the internal `Extension` and `PluginModule` shapes. The existing `adaptToDurable` (`adapters/durable.ts`) is reused after that step. The SDK never changes when internals do. The adapter does.

### 4.1 Entry point

```ts
export interface PluginDefinition {
  /** Tools, prompt sections and hooks (the "tools" extension point). */
  tools?: Tool[];
  sections?: Section[];
  hooks?: Hooks;
  /** Model providers (the "providers" extension point). */
  providers?: Record<string, ProviderDefinition>;
  engineProviders?: Record<string, EngineProviderDefinition>;
  /** Console panels (the "panels" extension point), declarative only. */
  panels?: PanelDefinition[];
  /** Background work. */
  lifecycle?: { start?(ctx: PluginLifecycleContext): void | Promise<void>; stop?(): void | Promise<void> };
}

export type PluginFactory = (ctx: PluginContext) => PluginDefinition | Promise<PluginDefinition>;
export function definePlugin(f: PluginFactory | PluginDefinition): PluginFactory;
```

The default export of the entry is `definePlugin(...)`. A static object is allowed for plugins that need no context.

### 4.2 Context

```ts
export interface PluginContext {
  pluginId: string;
  wolfName: string;
  wolfDen: string;
  workspace?: string;
  domains: readonly string[];
  /** Env narrowed to the manifest's permissions.env. */
  env: Readonly<Record<string, string>>;
  /** This plugin's wolf.yaml block: plugins.<id>.config, {} when absent. */
  config: Readonly<Record<string, unknown>>;
  /** Host signals. */
  capabilities: { askCards?: boolean };
  log: { info(m: string): void; warn(m: string): void };
}
```

Left out on purpose: `sweep`, `modelTable`, and the full `wolfConfig`. **Decided:** the first-party memory plugin gets them through a private `@wolfpack/plugin-sdk/internal` entry. It is not part of the public API, has no semver guarantee, is excluded from the golden test, and third-party plugins must not use it.

### 4.3 Tools (extension point `tools`)

Copied from `extension-api.ts`: `Tool`, `ToolContext`, `ToolResult` (including `card` and `endTurn`), `raisesCard`, `Section`, `SectionContext`, `Hooks` (`afterResponse`, `beforeCompact`), `HookContext`, `AssistantMessage`, `ConversationReads`, `ConversationClass`, `ConversationMessage`, `CardLookup`. `Card` and `CardAnswers` come from `@wolfpack/protocol` today. The SDK carries structural copies, with a type-compat check in the adapter's tests so that drift fails the build.

`Tool.parameters` is a TypeBox `TObject` from `@earendil-works/pi-ai` today. **Decided:** in the SDK it is plain JSON Schema (a minimal `JsonSchemaObject` type declared in the SDK). The adapter converts it to TypeBox. A typed helper may be added later as a convenience.

### 4.4 Providers (extension point `providers`)

This is the existing provider shape, moved into the SDK as types:

```ts
export interface ProviderDefinition {
  create(ctx: ProviderContext): ProviderInstance;   // today: PluginModule.createProvider
  models?(ctx: ProviderContext): readonly ModelInfo[]; // today: PluginModule.models (lookup-only, no start)
}
export interface EngineProviderDefinition {
  create(ctx: { env: Record<string, string>; config: EngineAdapterConfig }): EngineAdapter; // today: createEngineAdapter
}
```

The loader still registers through `registerProviderFactory` and `registerAdapter`. The `ANTHROPIC_API_KEY` stripping rule in `plugins.ts` (the adapter config loses `apiKey` unless the manifest declared that variable) carries over to `permissions.env.required`.

### 4.5 Console panels (extension point `panels`)

See section 8.3.

### 4.6 Future extension points (not in v1)

`channels` (inbound/outbound message transports) and `sources` (inputs that feed work items or the KB). Neither is in the v1 schema. `provides` and `PluginDefinition` ignore unknown keys only inside a minor SDK range, so adding these later is non-breaking.

## 5. Loading lifecycle and failure behaviour

### 5.1 One loader

A new loader (planned as `plugin-host/load.ts`; it lives in `packages/wolfd/src/plugins.ts`) replaces `loadPlugins`, which today is called only at `wolfd/run.ts` (startConfigured); the standalone `createWolfHarness` entry point was deleted in #180. That call site uses the new loader. Order:

1. **Resolve.** Read the enabled list from wolf.yaml (section 7). Bundled first-party plugins resolve from the install itself, not the plugins dir. Everything else resolves from `pluginsDir()/<id>/`.
2. **Validate.** Parse the manifest. Check `id`, the SDK range, `provides`, and the env variables the manifest says are required. Failure reports the plugin id and the fix.
3. **Register providers** before the model table is resolved (as today, so a plugin provider is a valid tier choice).
4. **Instantiate** the factory with `PluginContext`. Collect tools, sections, hooks, lifecycle. Adapt to internal `Extension` objects and hand them to the existing extension list in `wolfd/run.ts`.
5. **Publish panels** and the plugin status list to the hub/console (section 8).
6. **Lifecycle** `start`/`stop` run through the existing `startLifecycles` (`lifecycle.ts`).

### 5.2 Failure

Today an enabled plug-in that fails throws and the wolf does not start ("no silent fallback"). **Keep this**, and apply it to every enabled plugin, first-party included. Reasoning: a wolf that silently boots without memory or its provider can write wrong state and the owner would not notice. The change is the message and the escape hatch, not the behaviour:
- Errors name the plugin, the file, and the fix (as today, for example `Plug-in X needs ENV; set it and restart`).
- `wolfpack plugin disable <id> --wolf <name>` is the documented recovery, and the console shows a failed plugin on the Plugins list instead of only in logs.
- Not-found stays a warning only for the optional legacy `extensions:` names that today warn (`notFound`), and only during the migration window.

A plugin failing at runtime (a tool throws) behaves like any tool error: it returns `isError`. The loader does not catch what the engine already handles.

## 6. CLI and where installs live

Planned new file `packages/cli/src/commands/plugin.ts` (not present now: the plugin command was never added or was removed), registered beside the other commands in `packages/cli/src/commands/`:

| Command | Behaviour |
|---|---|
| `wolfpack plugin add <npm-spec \| ./folder> [--yes]` | Fetch (or copy), install production deps into `<pluginsDir>/<id>/`, validate the manifest, print permissions and ask for confirmation. Does not enable. |
| `wolfpack plugin remove <id>` | Refuses if any wolf on this machine has it enabled, unless `--force`. Deletes the folder. |
| `wolfpack plugin list [--json]` | Installed plugins on this machine: id, version, SDK range, and the wolves that enable it. Includes the bundled first-party plugins. |
| `wolfpack plugin enable\|disable <id> --wolf <name>` | Edits the wolf's wolf.yaml `plugins:` block (same writer as `wolf-config.ts`). |

Install location: `<packStateDir>/plugins/<id>/` (the existing `pluginsDir()`; `WOLFPACK_PLUGINS_DIR` overrides). It is per machine. Installing on a remote server is `wolfpack plugin add` there, over SSH or from the host's own console. No machine pushes plugins to another.

Local folders are **copied** into the plugins dir by default. The existing confinement check in `plugins.ts` refuses a real path outside the plugins dir, and that stays the rule. **Decided:** `wolfpack plugin add --link ./folder` is a dev mode that symlinks the folder instead. The loader allows a linked plugin only if it is recorded as linked by the CLI (for example a `linked` marker in the plugins dir), and `plugin list` and the console show it as `source: linked`.

Bundled first-party plugins ship inside the Wolfpack install and are listed by `plugin list` with `source: bundled`. They are not copied to the plugins dir.

## 7. wolf.yaml shape

```yaml
name: example-wolf
plugins:
  ask: true                 # first-party, defaults to on
  subagents: true
  visual-tools: true
  memory: true
  acme-bridge: true         # installed third-party or first-party-optional
  github:
    config: { defaultRepo: 1uk4/wolfpack }
```

- `plugins:` becomes a map from id to `true | false | { enabled?: boolean, config?: object }`. The list form (`plugins: [id, ...]`, today's schema validated in `config.ts`) is still accepted and means "enabled, no config". `loadWolfConfig` normalises both to the map.
- First-party ids default to **on** when absent. `false` disables.
- The old top-level `extensions:` list and per-extension blocks (`memory:` and others) are still read in the migration window. When both are present, `plugins:` wins. `extensions: [memory]` is treated as `plugins.memory: true`.
- `config` is validated by the plugin if it declares a `configSchema` (optional JSON Schema in the manifest).

## 8. Console: Plugins list, consent and panels

### 8.1 Plugins list

A new section in the Pack panel (`apps/console/components/pack/`, registered in `pack-section-bodies.tsx`), `pack-plugins.tsx`. It lists, per machine (the Pack panel already has a machine view, `pack-machines.tsx`):
- id, title, version, source (bundled / npm / local), SDK range and whether it is compatible with this host;
- state: enabled / disabled / failed (with the error), per wolf;
- provided extension points.

Enable and disable go through the existing wolf-settings route (`wolfd/lifecycle/wolf-settings.ts`), which already edits wolf.yaml. Install and remove stay CLI-only in v1 (installing arbitrary code from a web button is the wrong default).

### 8.2 Consent screen

Shown before first enable (console and `plugin add`). It is honest about the trust model:

> **GitHub** wants to: use the network (api.github.com), read env `GITHUB_TOKEN`, read this wolf's conversation.
> Plugins run inside the wolf with full access to your machine. These permissions describe what the plugin says it does. They are not enforced. Only enable plugins you trust.

First-party plugins skip it. Enabling records the accepted permission set in the wolf's settings. If an update changes the permissions, the plugin shows "needs re-approval" and does not load until accepted.

### 8.3 Declarative panels

A panel is JSON, rendered by the console. No plugin code runs in the browser. A plugin defines panels in `PluginDefinition.panels`; the host evaluates data sources server-side in the wolf (so a plugin's network access stays in the wolf process) and pushes the resulting view tree to the console.

```ts
export interface PanelDefinition {
  id: string;                       // unique per plugin
  title: string;
  /** Called by the host on open and on refresh. Returns the view tree. */
  render(ctx: PanelContext): PanelView | Promise<PanelView>;
  refreshSeconds?: number;
  actions?: Record<string, (args: Record<string, unknown>, ctx: PanelContext) => PanelView | void | Promise<PanelView | void>>;
}

export type PanelView =
  | { kind: "stack"; children: PanelView[] }
  | { kind: "text"; text: string; tone?: "normal" | "muted" | "warn" | "error" }
  | { kind: "heading"; text: string }
  | { kind: "list"; items: Array<{ title: string; subtitle?: string; badge?: string; href?: string; action?: string }> }
  | { kind: "table"; columns: string[]; rows: string[][] }
  | { kind: "keyvalue"; items: Array<{ key: string; value: string }> }
  | { kind: "button"; label: string; action: string; args?: Record<string, unknown> };
```

Rendering reuses the viewer registry in `apps/console/components/viewer/registry.tsx`. A new view kind `plugin-panel` is registered next to `frame`, `kb-entry` and `work-item` (in `register-renderers.ts`). It maps `PanelView` nodes to existing console components. Actions marked `destructive: true` in the panel definition show a confirmation in the console before they run. Other actions run on click. Links are restricted to `https:` and in-app routes. Text is escaped. There is no HTML node type. Frames (`show_view` kind `frame`) stay separate: they are wolf-written sandboxed HTML and are not a plugin extension point.

Transport: a new wolfd route (beside the existing routes in `wolfd/server.ts`) returns `GET /plugins/<id>/panels/<panelId>`, plus `POST` for actions. The console reaches it through the same path it uses for other wolf data, so it works over the hub too.

## 9. Versioning and upkeep

### 9.1 Semver range instead of `apiVersion`

- The integer `PLUGIN_API_VERSION` and the manifest and module `apiVersion` fields are replaced by the plugin's `peerDependencies["@wolfpack/plugin-sdk"]` range, checked at load against the SDK version the host ships (`semver.satisfies`). A mismatch is a load error naming both versions.
- Existing provider plugins (`apiVersion: 1`, `createProvider`, `createEngineAdapter`, `models` at the top of the module) are accepted unchanged through the deprecation window, via a small shim (planned as `plugin-host/legacy.ts`; not in the tree) that wraps them as a `PluginDefinition`. The loader logs one deprecation warning per load. Migration for authors: add the peer dependency, wrap the default export with `definePlugin({ providers: { <name>: { create, models } } })`, and move `requiredEnv` and `optionalEnv` into `permissions.env`. The shim is removed after the window (9.3). `packages/engine/src/providers/README.md` is rewritten for the new shape.

### 9.2 Policy

- The SDK follows strict semver. Before 1.0 a minor version may break. The SDK goes to 1.0.0 only when the first-party migration (section 10) is done and the contract tests have run through at least one release.
- Anything not exported from the package root is private and may change at any time.
- Any exported type, function or manifest field that changes needs a changelog entry.

### 9.3 Deprecation window

A deprecated feature stays for at least two minor SDK releases or 60 days, whichever is longer (a short window is acceptable for this audience). It logs a warning once per load and appears in the changelog under "Deprecated". The removal is a major version.

### 9.4 Enforcement

- **API-surface golden test.** `api-extractor` produces `packages/plugin-sdk/api/plugin-sdk.api.md`, which is committed. CI fails if the generated report differs from the committed one. Updating the report is deliberate, and the PR must also carry a changelog entry and a version bump (a second check verifies this).
- **Contract tests.** `packages/plugin-sdk/contract/` builds every first-party plugin against the SDK d.ts only (no workspace internals on its resolution path) and loads each through the real host loader with a fixture wolf. This runs in CI for every PR into stable. A first-party plugin that needs something the SDK does not export fails here, which forces an SDK addition or a redesign.
- **Changelog.** `packages/plugin-sdk/CHANGELOG.md`, Keep a Changelog format.
- **Manifest schema test.** The manifest JSON Schema is generated from the TypeScript type and checked into `docs/plugins/manifest.schema.json`.

## 10. First-party migration plan

Each step ships alone and leaves the wolf working. Plugins are bundled with the install and on by default. Order: ask, visual-tools, subagents, memory.

**Step 0: SDK and host skeleton.** Create `packages/plugin-sdk` and `plugin-host/` with the loader, adapter, legacy shim and manifest checks. Wire the `plugins:` map in `config.ts`. Nothing is migrated yet. The existing provider plug-ins still load through the shim. Shippable: no behaviour change.

**Step 1: ask.** `extensions/ask.ts` (`createAskExtension`, `AskBridge`) is today installed unconditionally in `wolfd/run.ts` along with the card guard (`createCardGuardExtension`). Move it into a bundled plugin `ask`. The card guard stays core (it is engine plumbing, not a feature). `capabilities.askCards` becomes true only if the `ask` plugin is on. Disabling ask removes the `ask` tool, and flows that depend on it (ticket grilling) degrade to plain text, as the capability flag already allows.

**Step 2: visual-tools.** The `show_view` objects extension (`createObjectsExtension(config.den, ...)` in `wolfd/run.ts`) and the diagram tool plugged into the visualizer agent (`diagrams.ts` holds the persisted-diagram rules) become a plugin `visual-tools`. The frames dir fence in `run.ts` (`fenceRoot(framesRoot(...))`) stays host code and is only created when the plugin is on. Unverified: the exact set of tools this plugin owns. Step 2 starts with an inventory.

**Step 3: subagents.** `createSubagentExtension` (`wolfd/subagent-tools.ts`: `subagent`, `subagent_message`, `subagents_list`, `subagent_stop`) becomes a plugin. `SubagentBridge`, slot management (`subagent-slots.ts`) and merge logic stay host services the plugin adapter wires in, because they are tied to the engine's conversation store. Disabling it removes the four tools. Work-item flows that spawn workers go through the work server, not these tools, so they are unaffected (unverified: confirm by checking `task_*` tool ownership in step 3).

**Step 4: memory.** `extensions/wolfpack-memory` (bundle at `<den>/extensions/wolfpack-memory/index.js`, loaded via `loader.ts`, key `memory`) becomes a bundled plugin. Disabling memory makes the wolf stateless: no observer, no consolidation, no den memory sections, no librarian sweep. The task tools must keep working, so they must not depend on this plugin (verify and fix in this step; open question 4). Memory needs host objects the SDK does not expose today (`sweep`, `modelTable`, KB roots, `hostConsolidationTimer`). Open question 3 covers how.

**Offline first run.** Bundled plugins are resolved from the install, never fetched. A test starts a wolf with no network and an empty plugins dir and asserts the four tool sets are present.

**Legacy.** `wolfpack sync` today deploys extension bundles to `<den>/extensions/<name>/index.js` (see `packages/cli/src/bundle.ts` and the `AVAILABLE_EXTENSIONS` registry in `packages/cli/src/core/extensions.ts`). After step 4 the registry keeps only `browser`, and sync stops shipping memory as a den extension.

**Outside the five.** A login-based provider (work-wolfpack-dcyQcRG) ships as an external provider plugin outside this repository (ADR 0124). GitHub (work-wolfpack-X81Bly4) ships as a tools-only plugin.

## 11. Licensing

- Core (monorepo): **AGPL-3.0**.
- `@wolfpack/plugin-sdk`: **MIT**.
- Plugins: any licence, subject to the exception below. A plugin that imports only the SDK is not a derivative of the core.
- The same rule is stated in the docs tree page, `README` of the SDK, and the plugin author guide.

**Draft plugin exception clause** (to be added to the core's `LICENSE` as an "Additional permission" under AGPL-3.0 section 7). **Have a lawyer check this before it ships.**

> **Plugin Exception.** As an additional permission under section 7 of the GNU Affero General Public License version 3, you may create, distribute and license a plugin under terms of your choice, including proprietary terms, provided that the plugin interacts with Wolfpack only through the interfaces published in the `@wolfpack/plugin-sdk` package (the "Plugin API"). A plugin so written is treated as a separate work and is not a work based on Wolfpack. This permission does not extend to code that imports, copies or links Wolfpack source files other than the Plugin API, or that modifies Wolfpack itself. Such code remains subject to this licence. The exception covers the plugin's own code only: it does not relicense Wolfpack, and you must still comply with the licence for any part of Wolfpack you modify or redistribute.

First-party plugins that live in the monorepo and bundle core packages (memory, subagents) stay AGPL. Only plugins written purely against the SDK get the exception.

## 12. Risks and decisions

Decided by the owner (2026-11-28): (2) JSON Schema for tool parameters; (3) private `plugin-sdk/internal` entry for first-party memory; (5) `--link` dev mode, yes; (6) confirmation only for actions marked destructive; (7) keep refusing to start when an enabled plugin fails, including from the phone.

1. **No enforcement.** Declared permissions can be false. The consent screen says so. A malicious plugin owns the wolf's machine. Mitigation in v1 is social: install from known sources, a clear warning, no auto-update of third-party plugins.
2. **`Tool.parameters` is a TypeBox type** (`@earendil-works/pi-ai`) in `extension-api.ts`. The SDK cannot import it. Options: the SDK declares a minimal JSON-Schema type and the adapter converts, or the SDK takes `@earendil-works/pi-ai` as a peer. Needs the owner's call before step 0. Recommendation: JSON Schema, with a `Type` helper only as a convenience re-export later.
3. **Memory needs host internals** (`SweepManager`, `ModelTable`, KB roots, engine-ready hooks). Either the SDK grows a narrow `host` service block, or first-party plugins are allowed a non-public `@wolfpack/plugin-sdk/internal` entry that third parties cannot rely on. Contract tests then cannot cover memory fully. Recommendation: decide at step 4, keep memory last.
4. **"Task tools must still work with memory off."** Not verified. The task tools live outside `packages/wolfd/src/extensions/`, and it is not confirmed that they have no dependency on the memory extension (the `bind.ts` and `task-notice.ts` modules in `wolfd/` suggest some coupling to conversation state). Check in step 4.
5. **Local dev link.** Copy-only install conflicts with the author workflow. A `plugin add --link` mode needs a documented relaxation of the confinement check.
6. **Plugin-defined panel actions** run plugin code on a console click. They are authorised through the wolf's existing auth. Decide whether actions need confirmation for destructive operations.
7. **Failure policy.** Keeping "throw on failure" for first-party plugins means one bad bundled plugin blocks boot. The recovery is `plugin disable`. Confirm that is acceptable for the phone-only user.
8. **Version of the 0.x SDK.** Caret ranges on `0.x` do not behave like `1.x`. Plugin authors pin tightly until 1.0.

## 13. Task breakdown (after approval)

1. **SDK package and API-surface test.** `packages/plugin-sdk` exists, builds, is MIT, exports the types in section 4, and an api-extractor report is committed and enforced in CI.
2. **Plugin host loader.** One loader reads manifests, checks the SDK range and `provides`, applies env narrowing, adapts to internal extensions, and still fails startup on an enabled failure.
3. **Legacy provider shim.** Existing `apiVersion: 1` provider plug-ins load unchanged with one deprecation warning; the providers README is rewritten.
4. **wolf.yaml `plugins:` map.** Both list and map forms parse; first-party default on; `extensions:` still honoured.
5. **`wolfpack plugin` commands.** `add`, `remove`, `list`, `enable`, `disable` work on a Mac and on a remote server, with the permission prompt.
6. **Console Plugins list and consent screen.** Pack panel shows state per wolf and machine, failures with their errors, and the consent screen before first enable.
7. **Declarative panels.** `plugin-panel` view kind renders the `PanelView` tree and runs actions; links and text are safe.
8. **Migrate ask.** `ask` is a bundled plugin; disabling it removes the tool and clears `askCards`.
9. **Migrate visual-tools.** Inventory done; the plugin owns `show_view` and diagram tools; disabling removes them.
10. **Migrate subagents.** The four subagent tools come from the plugin; disabling removes them.
11. **Migrate memory.** Memory is a bundled plugin; with it off the wolf is stateless and task tools still work; first run works offline.
12. **External provider plugin.** A login-based provider installs as a provider plugin from a private repository (ADR 0124).
13. **GitHub plugin.** Tools-only plugin gives PRs, issues and CI status.
14. **Contract tests in CI.** Every first-party plugin builds against the SDK d.ts only and loads through the host loader.
15. **Docs.** Author guide, generated API reference, example plugin, docs-tree page (work-wolfpack-TfnlGbl), changelog, and semver and deprecation policy.
16. **Licensing.** Owner-approved, lawyer-checked plugin exception in `LICENSE` and the docs, SDK `LICENSE` file added.
