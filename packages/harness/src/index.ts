export { loadWolfConfig, type WolfConfig } from "./config.js";
export { loadPlugins, pluginsDir, type PluginModule, type PluginContext } from "./plugins.js";
export { registerProviderFactory } from "@wolfpack/engine/providers/index.js";
export { makeStatelessFactory, claudeStatelessModels } from "@wolfpack/engine/providers/claude-stateless.js";
export * from "./engine/index.js";
export { createWolfIdentityExtension } from "./extensions/wolf-identity.js";

// Unified extension API
export {
  defineExtension,
  defineTool,
  section,
  supportsRuntime,
  Type,
  type Extension,
  type ExtensionFactory,
  type ExtensionContext,
  type HostCapabilities,
  type ExtensionLifecycle,
  type LifecycleContext,
  type Tool,
  type Section,
  type Hooks,
  type Runtime,
  type ToolContext,
  type ToolResult,
  type SectionContext,
  type HookContext,
  type AssistantMessage,
} from "./extension-api.js";
export { readWorkspacesConfig } from "./wolfd/run.js";
export { adaptToDurable } from "@wolfpack/engine/providers/durable.js";
export { loadExtensions as loadUnifiedExtensions, type LoadResult } from "./loader.js";
