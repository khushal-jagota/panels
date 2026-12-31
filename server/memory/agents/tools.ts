import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { MEMORY_AGENT_COMMANDS } from '../commands.ts';
import type { MemoryCommandAnswer, MemoryCommandDescription } from '../contracts.ts';

export interface Picture {
  readonly mimeType: string;
  readonly data: string;
}
/** All that an agent can do that works in the memory. It has no shell, no file and no network. */
export interface MemoryTools {
  readonly picture?: (number: number) => Picture | undefined;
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
const text = { type: 'string' } as const;
const SCHEMA = 'docs/GBRAIN_RECOMMENDED_SCHEMA.md';
const INDEX = 'docs/guides.txt';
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
    description: `Reads a GBrain skill such as skills/ingest/SKILL.md or ${SCHEMA}. See ${INDEX} for more exact guide paths.`,
    inputSchema: { type: 'object', required: ['path'], properties: { path: text } },
  },
];

/** Guide paths index the packaged texts. They never select a file on the home machine. */
export class GuideNotShipped extends Error {
  constructor() {
    super('This guide is not shipped with Regular Staff');
  }
}
let guides: Record<string, string> | undefined;
export async function read_skill(folder: string | null, path: string): Promise<string> {
  if (path.startsWith('docs/')) {
    try {
      if (path === SCHEMA || path === INDEX)
        return await readFile(new URL(path, import.meta.url), 'utf8');
      if (!guides) {
        const data = await readFile(new URL('docs/guides.json.gz', import.meta.url));
        guides = JSON.parse((await promisify(gunzip)(data)).toString()) as Record<string, string>;
      }
      if (!Object.hasOwn(guides, path)) throw new GuideNotShipped();
      return guides[path]!;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new GuideNotShipped();
      throw error;
    }
  }
  const root = resolve(folder ?? '');
  const file = resolve(root, path.replace(/^skills\//, ''));
  if (folder === null || !file.startsWith(root + sep)) throw new Error('There is no such skill');
  return readFile(file, 'utf8');
}

async function use_tool(
  tools: MemoryTools,
  name: string,
  given: Readonly<Record<string, unknown>>,
): Promise<MemoryCommandAnswer> {
  const answer = (value: string) => ({ is_error: false, text: value, notices: [] });
  if (name === 'read_skill')
    return answer(await read_skill(tools.skills_folder, String(given.path)));
  const commands = (await tools.commands()).filter((one) =>
    MEMORY_AGENT_COMMANDS.includes(one.name),
  );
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
  if (method === 'tools/list')
    return result({
      tools: tools.picture
        ? [
            ...TOOLS,
            {
              name: 'view_picture',
              description: 'Open a picture by number, starting at 1.',
              inputSchema: {
                type: 'object',
                properties: { number: { type: 'integer', minimum: 1 } },
                required: ['number'],
              },
            },
          ]
        : TOOLS,
    });
  if (method !== 'tools/call')
    return { jsonrpc: '2.0', id, error: { code: -32601, message: 'There is no such method' } };
  if (params?.name === 'view_picture' && tools.picture) {
    const picture = tools.picture(Number(params.arguments?.number));
    return picture
      ? result({ content: [{ type: 'image', ...picture }] })
      : result({ isError: true, content: [{ type: 'text', text: 'Unknown picture number' }] });
  }
  let answer: MemoryCommandAnswer;
  try {
    const input = JSON.stringify(params?.arguments ?? {}).replaceAll('@\u2060', '@');
    answer = await use_tool(tools, params?.name ?? '', JSON.parse(input));
  } catch (error) {
    const words = error instanceof Error ? error.message : String(error);
    answer = { is_error: true, text: words, notices: [] };
  }
  const content = [answer.text, ...answer.notices].map((one) => ({ type: 'text', text: one }));
  return result({ content, isError: answer.is_error });
}
