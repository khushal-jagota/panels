import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { MemoryCommandAnswer, MemoryCommandDescription } from '../contracts.ts';

/** All that an agent can do that works in the memory. It has no shell, no file and no network. */
export interface MemoryTools {
  commands(): Promise<readonly MemoryCommandDescription[]>;
  use(name: string, input: unknown): Promise<MemoryCommandAnswer>;
  /** The skills of GBrain, word for word. Null in a package without them. */
  readonly skills_folder: string | null;
}
export interface ToolRequest {
  readonly id?: number | string;
  readonly method: string;
  readonly params?: {
    readonly protocolVersion?: string;
    readonly name?: string;
    readonly arguments?: Readonly<Record<string, unknown>>;
  };
}
/**
 * All commands of GBrain that an agent can use here: those that the skills of its work name. Read
 * the code of a command in GBrain before you add it.
 */
export const AGENT_COMMANDS = [
  ...['search', 'query', 'search_exact', 'find_pages', 'list_pages', 'resolve_slugs', 'whois'],
  ...['get_page', 'get_raw_data', 'get_tags', 'get_timeline', 'get_versions'],
  ...['get_links', 'get_backlinks', 'entity', 'entity_timeline', 'find_conflicts', 'recall'],
  ...['put_page', 'edit_page', 'append_page', 'put_raw_data', 'get_write_request'],
  ...['add_link', 'add_tag', 'add_timeline_entry', 'remember', 'takes_add', 'takes_update'],
  ...['delete_page', 'restore_page', 'revert_version'],
];
const text = { type: 'string' } as const;
const TOOLS = [
  {
    name: 'list_commands',
    description:
      'The commands of the memory (GBrain). With a name, what this one command needs as input.',
    inputSchema: { type: 'object', properties: { name: text } },
  },
  {
    name: 'use_command',
    description: 'Uses one command of the memory (GBrain) and gives its answer.',
    inputSchema: {
      type: 'object',
      required: ['name', 'input'],
      properties: { name: text, input: { type: 'object' } },
    },
  },
  {
    name: 'read_skill',
    description: 'Reads one file of the skills of GBrain, such as skills/ingest/SKILL.md.',
    inputSchema: { type: 'object', required: ['path'], properties: { path: text } },
  },
];

async function use_tool(
  tools: MemoryTools,
  name: string,
  given: Readonly<Record<string, unknown>>,
): Promise<MemoryCommandAnswer> {
  const answer = (value: string) => ({ is_error: false, text: value, notices: [] });
  if (name === 'read_skill') {
    const root = resolve(tools.skills_folder ?? '');
    const path = resolve(root, String(given.path).replace(/^skills\//, ''));
    if (tools.skills_folder === null || !path.startsWith(root + sep))
      throw new Error('There is no such skill');
    return answer(await readFile(path, 'utf8'));
  }
  const commands = (await tools.commands()).filter((one) => AGENT_COMMANDS.includes(one.name));
  const wanted = given.name === undefined ? null : String(given.name);
  const found = commands.find((command) => command.name === wanted);
  if (wanted !== null && !found)
    throw new Error(
      `You cannot use the command ${wanted} here. \`list_commands\` shows all that you can use.`,
    );
  if (name === 'use_command' && found) return tools.use(found.name, given.input ?? {});
  if (name !== 'list_commands') throw new Error(`There is no tool ${name}`);
  return answer(
    found
      ? JSON.stringify(found)
      : commands
          .map((command) => `${command.name}: ${command.description.split('\n')[0]}`)
          .join('\n'),
  );
}
/** The part of MCP that Claude and Codex need. Null for a message that wants no answer. */
export async function answer_tools(tools: MemoryTools, request: ToolRequest): Promise<unknown> {
  const { id, method, params } = request;
  if (id === undefined) return null;
  const result = (value: unknown) => ({ jsonrpc: '2.0', id, result: value });
  if (method === 'initialize')
    return result({
      protocolVersion: params?.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'memory', version: '1' },
    });
  if (method === 'ping') return result({});
  if (method === 'tools/list') return result({ tools: TOOLS });
  if (method !== 'tools/call')
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'There is no such method' } };
  let answer: MemoryCommandAnswer;
  try {
    answer = await use_tool(tools, params?.name ?? '', params?.arguments ?? {});
  } catch (error) {
    const words = error instanceof Error ? error.message : String(error);
    answer = { is_error: true, text: words, notices: [] };
  }
  const content = [answer.text, ...answer.notices].map((one) => ({ type: 'text', text: one }));
  return result({ content, isError: answer.is_error });
}
