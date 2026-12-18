import { defineTool, type Tool, type ToolContext, type ToolResult } from "@wolfpack/harness/extension";

/** A tool result that also carries `details` (structured data beside the text; the runtime reads only the fields of ToolResult). */
export type DetailedToolResult = ToolResult & { details?: unknown };

/**
 * defineTool for a tool whose `execute` takes the arguments its TypeBox schema describes. `Tool.execute` receives `unknown`
 * (the runtime validates against `parameters` before calling), so the typed handler is widened once here.
 */
export function defineTypedTool<A>(tool: Omit<Tool, "execute"> & { execute: (args: A, context: ToolContext) => Promise<ToolResult> }): Tool {
  return defineTool(tool as unknown as Tool);
}
