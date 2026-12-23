# Model providers

wolfd and the VPS harness build ONE pi-ai model registry from the providers the configured tiers name.
Each tier in `models.json` carries `{ provider, model }` (`piModel` is `<provider>/<model>`):

```json
{ "tiers": {
    "main":  { "model": "claude-opus-5-5",   "piProvider": "claude-stateless", "piModel": "claude-stateless/claude-opus-5-5" },
    "smart": { "model": "claude-sonnet-5-5", "piProvider": "claude-stateless", "piModel": "claude-stateless/claude-sonnet-5-5" },
    "fast":  { "model": "claude-haiku-5-5",  "piProvider": "anthropic",     "piModel": "anthropic/claude-haiku-5-5" } } }
```

Naming: in config INPUT (`config.yaml` / `wolf.yaml` `models.<tier>.provider`) `provider` is the pi provider. In the resolved
`models.json`, `provider` is the ENGINE provider (`claude-stateless` → `claude-agent-sdk`) and `piProvider` is the pi provider.

Author it in `~/.wolfpack/config.yaml` (or `wolf.yaml`): `models: { fast: { provider: anthropic, model: claude-haiku-5-5 } }`.
A tier without `provider` takes the legacy `transport` default (`subscription` → claude-stateless, `api` → anthropic), so old
configs and old `models.json` files (no `piProvider`) keep working. Keys come from `~/.wolfpack/.env`.

Only the providers actually named are built: a config with no `claude-stateless` tier never loads it.

## Adding a provider (OpenRouter example)

1. One entry in `providers/index.ts`:

   ```ts
   import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter"; // pi-ai's provider factory
   PROVIDER_FACTORIES.openrouter = () => ({ provider: openrouterProvider() }); // reads OPENROUTER_API_KEY
   ```

   Optional hooks on the handle: `forget(sessionId)` (a conversation ended) and `dispose()` (wolf shutdown).
   Requires a pi-ai provider module: pi-ai 1.4.0 ships `providers/openrouter` (checked in node_modules), so that import
   exists; other providers need their own module.
2. Config: `models: { main: { provider: openrouter, model: <openrouter model id> } }` and the key in `~/.wolfpack/.env`.

This is one map entry plus config for the main and subagent (pi-durable) paths. Engine steps (memory, consolidation,
KB sweep, librarian) read `smart` / `fast` through the engine adapters, which exist only for anthropic and
the Agent SDK providers: `resolveModelTable` refuses any other provider on those two tiers, so only `main` can use a new provider today.

A den may hold stored model refs to providers a wolf no longer uses; those register lookup-only (resolvable, never served).

Subagent and memory paths do not require thinking or prompt caching: thinking is only passed when a tier sets it.

## `claude-stateless` (the subscription provider)

`claude-stateless` (`providers/claude-stateless.ts`) is the default Max-subscription provider for every tier. Each model
round is one short-lived Agent SDK query over a resumable session file (no parked child). It needs
`CLAUDE_CODE_OAUTH_TOKEN`. State lives in a state dir next to the den, NOT in it (the den is Syncthing-synced on VPS wolves):
`<dirname(WOLF_DEN)>/claude-stateless/<basename(WOLF_DEN)>/` holds `sessions/` (session files, the fixed CLI cwd) and
`debug.log` (JSON lines, always on). wolfd sets `WOLF_DEN`; the factory throws without it. The model table is pi-ai's
anthropic catalog (no dated ids, zero cost, 1M context only for ids measured to serve it), built in `claude-stateless.ts`.

Engine steps (memory, consolidation, KB sweep, librarian) reach it through the `claude-agent-sdk` adapter.

**The retired `claude-bridge` provider (pi-claude-bridge durable-core) is gone.** It is not aliased: a config or models.json naming it is an unknown provider.

## Provider plug-ins

A provider (and its engine adapter) can plug in from outside the repo. No provider is named in the hook: a plug-in brings its own ids.

**Where plug-ins live.** A plug-in is a folder `<plugins dir>/<id>/` (default `<WOLFPACK_HOME>/plugins`, override `WOLFPACK_PLUGINS_DIR`) whose `package.json` has a `wolfpack` manifest:

```json
{ "wolfpack": { "apiVersion": 1, "entry": "./dist/index.js", "requiredEnv": ["MY_TOKEN"], "optionalEnv": ["MY_REGION"],
                "providers": ["my-provider"], "engineProviders": ["my-provider"] } }
```

`providers` are pi model-provider ids (usable on the main tier); `engineProviders` are engine-adapter ids (needed on the smart and fast tiers, which run memory, consolidation and the KB sweep).

**Exports.** The entry's default export is `{ apiVersion: 1, createProvider?(ctx), createEngineAdapter?({ env, config }), models?(ctx), warm?({ env }) }` (types `PluginModule` / `PluginContext`, exported from `@wolfpack/engine/plugins`, a subpath so the main entry stays free of provider code). `ctx.env` holds only the names in `requiredEnv` (each must be set, or loading stops) plus those in `optionalEnv` that are set. `warm()` is optional: a host calls it ahead of the first call (hubd's curator does, shortly after start) for whichever provider serves the smart tier; it is registered for every id in `providers` and `engineProviders`. Built-in providers can register the same hook (`registerWarm`).

**Trust.** Plug-in code runs in-process, with full access to `process.env`, the filesystem and the network. `ctx.env` (narrowed to `requiredEnv` / `optionalEnv`) is a convenience, not a security boundary: enable only plug-ins you trust as much as Wolfpack itself.

**Toolkit.** `ctx.kit` (also handed to `createEngineAdapter`; type `PluginKit`) lets a standalone plug-in, which may not import `@wolfpack/*`, use what wolfpack must recognise: `kit.errors.LlmInfraError` / `OutputTruncatedError` (throw them from an engine adapter; the sweep and memory steps test them with `instanceof`), `kit.guardStreams(provider, { provider: id })` (a synchronous throw from `stream()` becomes an `error` event), `kit.withRoundRetry(stream, log?, forget?)` and `kit.rewriteTurnLimit(queryFn, log?)` (retry of a dropped tool call or empty acknowledgement; the two share per-round state, use them together), and `kit.continuePrompt`. The kit is one frozen instance per process. A plug-in without @wolfpack imports can copy this type:

```ts
interface PluginKit {
  errors: {
    LlmInfraError: new (message: string, options?: { cause?: unknown }) => Error;
    OutputTruncatedError: new (model: string, maxTokens: number, outputLength: number) => Error;
  };
  guardStreams<T extends object>(provider: T): T;
  withRoundRetry: (...args: any[]) => any;
  rewriteTurnLimit: (...args: any[]) => any; // wraps a `query` function with a `maxTurns` option
  continuePrompt: string;
}
```

**Who loads it.** `loadPlugins({ enabled })` registers through `registerProviderFactory` / `registerAdapter`, the registries the built-ins use, before the model table is resolved. A plug-in loads once per process; loading it again is a no-op. A load that fails registers nothing: every id (provider, engine adapter, warm-up) is checked for clashes first, and a failure midway is rolled back.
- wolfd: wolf.yaml `plugins: [my-plugin]` (the folder name), at startup. A folder alone never runs code.
- hubd: env `HUBD_PLUGINS=my-plugin,other` (comma-separated folder names, same plug-ins folder), loaded at startup before the curator builds its model table. Its warm-up call uses the smart tier's provider.
- Standalone commands that call models (`wolfpack-consolidate`, `wolfpack-kb`): `loadWolfPlugins()` reads the wolf's `plugins:` from `<WOLF_DEN>/../wolf.yaml` before resolving the table. The `wolfpack` CLI resolves tables but makes no model calls, so it loads nothing.

**Label and model list.** The manifest may carry `label` (a name for the owner, at most 64 characters; default: the plug-in id). The optional `catalog(ctx)` export returns `[{ provider, label, models: [{ id, label, hint?, contextWindow?, price?: { input, output } }] }]` (`price` is USD per million tokens, the meaning of `ModelRow.price` in `@wolfpack/protocol`; schema `PluginCatalogProviderSchema`). Every `provider` must be listed under the manifest's `providers`, or loading stops. `loadedPlugins()`, `pluginLabel(providerId)` and `pluginCatalog()` read what was loaded; wolfd's `/healthz` carries `pluginCatalog()` as `providers`, and workerd copies it into the wolfd inventory entry (`InventoryEntry.providers`, optional, at most 8) so the hub can list the plug-in's models.

A wrong `apiVersion`, a missing `requiredEnv` variable, an id that clashes with a built-in or another plug-in, or an entry that is missing or fails to import stops startup with a message naming the plug-in. No fallback.

**Trust.** Enabling a plug-in means trusting it like any code you install. It runs inside the wolf's process, outside any sandbox. `ctx.env` is what wolfpack hands it, not a security boundary. `WOLFPACK_PLUGINS_DIR` decides where code is loaded from; the entry and folder must resolve inside that folder (symlinks are followed, then checked). A plug-in needs its own provider id: built-in and legacy ids (`anthropic`, `claude-stateless`, `claude-bridge`) are taken. In the Mac app, `claude-stateless` is a stub. Plug-in tiers are checked when the wolf starts, not by `wolfpack pack apply` or `wolfpack wolf set`. Engine plug-ins serve steps that run in the wolf process (memory, consolidation and KB sweep run on the wolfd main thread through the memory extension, not in a worker or child process), because the adapter registry lives on `globalThis`; a step moved to a worker thread or child process would not see them.

## When models.json is regenerated from wolf.yaml

wolfd rebuilds a wolf's `models.json` at start whenever its wolf.yaml has a `models:` block, for local wolves and for VPS wolves (home `wolf-<id>`) alike; wolf.yaml is the source of truth and hand edits are overwritten. Without a `models:` block the file is left alone, and so it is when the wolf's location cannot be detected or `WOLFPACK_MODELS_FILE` is set (that skip happens in wolfd's start path, not in the regeneration function). Each start logs one `models: …` line saying which happened.
