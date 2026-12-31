/**
 * In-memory per-machine record of account tools and plugin servers reported by running agents
 * (Claude Code init frames and Codex app catalogs). Never persisted to disk and holds no secrets.
 */
import type { ObservedRuntimeTool } from '../../../connections/found_contracts.ts';

const by_program = new Map<string, readonly ObservedRuntimeTool[]>();

export function record_observed_runtime_tools(
  program: string,
  tools: readonly ObservedRuntimeTool[],
): void {
  const seen = new Set<string>();
  const unique: ObservedRuntimeTool[] = [];
  for (const tool of tools) {
    const key = `${tool.kind}:${tool.account ?? ''}:${tool.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(tool);
  }
  by_program.set(program, unique);
}

export function list_observed_runtime_tools(): ObservedRuntimeTool[] {
  const out: ObservedRuntimeTool[] = [];
  for (const list of by_program.values()) out.push(...list);
  return out;
}

/** Null before the first run of this program since the service started. */
export function observed_plugin_servers(program: string): string[] | null {
  const tools = by_program.get(program);
  return tools?.flatMap(({ kind, name }) => (kind === 'plugin_server' ? [name] : [])) ?? null;
}

export function clear_observed_runtime_tools(): void {
  by_program.clear();
}
