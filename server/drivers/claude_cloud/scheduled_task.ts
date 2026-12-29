/**
 * Starts Claude in the cloud: https://code.claude.com/docs/en/routines. Only Claude Code can make and
 * run a scheduled task with the sign-in of the machine, so a small model makes each call. Our program
 * reads the result of the tool, and never the words of the model.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { is_record } from '../../core/records.ts';
import { OneShotChildren } from '../../lifecycle/one_shot_children.ts';
import { run_claude_probe_session } from '../claude/runtime/probe_session.ts';
import { maker_environment, type Start } from '../makers_cloud/contracts.ts';

const CALL_SECONDS = 90;
const CALL_TRIES = 3;
const YEAR_MS = 365 * 24 * 60 * 60_000;
const PROMPT =
  'Regular Staff sends you messages in this session. Do no work before the first one. Answer now only: ready';
const TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'];
/** The person gets no message on the phone from each session. */
const NO_TOOLS = ['PushNotification', 'SendUserFile'];
const NO_ANSWER = 'Claude did not answer the start. Try again later.';

class NoResult extends Error {}
type Input = Readonly<Record<string, unknown>>;
/** `ran`: the tool can have done its work, but its result did not arrive. */
type Called<T> = { readonly value: T } | { readonly ran: boolean; readonly words: string };
/** Calls one tool of Claude Code one time, with exactly this input. */
export type CallTool = <T>(
  tool: string,
  input: Input,
  read: (text: string) => T | null,
) => Promise<Called<T>>;

const blocks = (message: unknown): Record<string, unknown>[] => {
  const content = is_record(message) ? message.content : null;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter(is_record) : [];
};
const texts = (block: Record<string, unknown>): string[] =>
  typeof block.text === 'string'
    ? [block.text]
    : block.type === 'tool_result'
      ? blocks(block).flatMap(texts)
      : [];

export function claude_code_tools(executable: string, cwd: string): CallTool {
  return async (tool, input, read) => {
    let given = false;
    let ran = false;
    try {
      const value = await run_claude_probe_session(
        executable,
        new OneShotChildren(),
        { environment: maker_environment() },
        {
          timeout_seconds: CALL_SECONDS,
          timed_out_message: NO_ANSWER,
          unavailable: NoResult,
          message: `Call ${tool} once with exactly this input: ${JSON.stringify(input)}`,
          options: {
            cwd,
            model: 'haiku',
            systemPrompt: 'You call one tool and say nothing.',
            tools: [tool],
            settingSources: [],
            mcpServers: {},
            strictMcpConfig: true,
            persistSession: false,
            permissionMode: 'default',
            // The person agreed to these calls. Each other call, and a second one, gets a no.
            async canUseTool(asked, asked_input) {
              if (given || asked !== tool || !isDeepStrictEqual(asked_input, input))
                return { behavior: 'deny', message: 'Not this call.' };
              given = true;
              return { behavior: 'allow', updatedInput: asked_input };
            },
          },
          async read(cli) {
            for await (const said of cli) {
              if (said.type === 'assistant')
                ran ||= blocks(said.message).some(
                  (block) => block.name === tool && isDeepStrictEqual(block.input, input),
                );
              if (said.type === 'user' && ran)
                for (const text of blocks(said.message).flatMap(texts)) {
                  const found = read(text);
                  if (found !== null) return found;
                }
              if (said.type === 'result')
                throw new NoResult(
                  // Without an error, these are only words of the model.
                  said.subtype === 'success' && said.is_error ? said.result : NO_ANSWER,
                );
            }
            throw new NoResult(NO_ANSWER);
          },
        },
      );
      return { value };
    } catch (error) {
      return { ran, words: error instanceof NoResult ? error.message : NO_ANSWER };
    }
  };
}

interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}
/** A line with the state, then JSON, and after a change one more line. */
function read_answer(text: string): Answer | null {
  const [, status, json] = /^HTTP (\d{3})\n(\{.*\})/s.exec(text) ?? [];
  if (!json) return null;
  const body: unknown = JSON.parse(json);
  return is_record(body) ? { status: Number(status), body } : null;
}
const read_environment = (text: string) =>
  /^- id: (env_\w+), kind: anthropic_cloud, name: "Default"/m.exec(text)?.[1] ??
  /^- id: (env_\w+), kind: anthropic_cloud/m.exec(text)?.[1] ??
  null;

/** What a start depends on. A person can change a task on the website. */
interface Setup {
  readonly model: string;
  readonly projects: readonly string[];
}
function has_setup(task: unknown, { model, projects }: Setup): boolean {
  if (!is_record(task) || !is_record(task.session_request)) return false;
  const { config, events } = task.session_request;
  if (!is_record(config) || !Array.isArray(config.sources) || !Array.isArray(events)) return false;
  return isDeepStrictEqual(
    [
      ...[task.enabled, task.persist_session, task.mcp_connections, config.model],
      config.sources.map((source) => (is_record(source) ? source.url : null)),
      ...[config.allowed_tools, config.disallowed_tools],
      events.map((event) => (is_record(event) ? blocks_text(event.payload) : null)),
    ],
    [false, false, [], model, projects, TOOLS, NO_TOOLS, [PROMPT]],
  );
}
const blocks_text = (payload: unknown) =>
  is_record(payload) ? blocks(payload.message).flatMap(texts).join('') : null;
const new_task = ({ model, projects }: Setup, environment_id: string) => ({
  name: `Regular Staff: ${projects[0]!.split('/').at(-1)}, ${model}`,
  enabled: false,
  // Claude wants a date. A task that is switched off does not start on it.
  run_once_at: new Date(Date.now() + YEAR_MS).toISOString().replace(/\.\d+/, ''),
  clear_mcp_connections: true,
  job_config: {
    ccr: {
      environment_id,
      product_surface: 'PRODUCT_SURFACE_CODE_REMOTE',
      session_context: {
        model,
        sources: projects.map((url) => ({ git_repository: { url } })),
        allowed_tools: TOOLS,
        disallowed_tools: NO_TOOLS,
      },
      events: [
        {
          data: {
            uuid: randomUUID(),
            session_id: '',
            type: 'user',
            parent_tool_use_id: null,
            message: { role: 'user', content: PROMPT },
          },
        },
      ],
    },
  },
});

const refused = (words: string) => ({ state: 'refused', words }) as const;
function refusal({ status, body }: Answer) {
  if (status >= 500) return refused(NO_ANSWER);
  if (status === 429) return refused('Claude permits no more starts now. Try again later.');
  const why = is_record(body.error) ? body.error.message : null;
  return refused(
    `Claude refused the start: ${typeof why === 'string' ? why.slice(0, 300) : `error ${status}`}`,
  );
}

/**
 * Starts one session for these projects. There is one task for each setup, and nobody changes it, so
 * two Tickets cannot change the project or the model of each other. The machine keeps its ID, because
 * Claude Code shows only the first page of the list of all tasks.
 */
export async function start_session(
  setup: Setup,
  { call, saved }: { readonly call: CallTool; readonly saved: string },
): Promise<Start> {
  const mark = createHash('sha256').update(JSON.stringify(setup)).digest('hex').slice(0, 16);
  const file = join(saved, `scheduled-task-${mark}`);
  /** A call that did not run can go again. */
  async function call_again<T>(tool: string, input: Input, read: (text: string) => T | null) {
    for (let tries = 1; ; tries += 1) {
      const called = await call(tool, input, read);
      if ('value' in called || called.ran || tries === CALL_TRIES) return called;
    }
  }
  const trigger = (input: Input) => call_again('RemoteTrigger', input, read_answer);

  async function saved_task(): Promise<string | null | Start> {
    let id: string;
    try {
      id = readFileSync(file, 'utf8');
    } catch {
      return null;
    }
    const got = await trigger({ action: 'get', trigger_id: id });
    if (!('value' in got)) return refused(got.words);
    if (got.value.status === 404) return null;
    if (got.value.status !== 200) return refusal(got.value);
    return has_setup(got.value.body.trigger, setup) ? id : null;
  }
  async function make_task(): Promise<string | Start> {
    const environment = await call_again('Skill', { skill: 'schedule' }, read_environment);
    if (!('value' in environment))
      return refused(
        environment.ran
          ? 'Claude did not name a cloud environment. Open claude.ai/code one time and make one, then try again.'
          : environment.words,
      );
    const made = await trigger({ action: 'create', body: new_task(setup, environment.value) });
    if (!('value' in made)) return refused(made.words);
    const { status, body } = made.value;
    if (status !== 200) return refusal(made.value);
    const { trigger: task } = body;
    if (!has_setup(task, setup) || !is_record(task) || typeof task.id !== 'string')
      return { state: 'changed' };
    writeFileSync(file, task.id, { mode: 0o600 });
    return task.id;
  }
  const task = (await saved_task()) ?? (await make_task());
  if (typeof task !== 'string') return task;
  const started = await trigger({ action: 'run', trigger_id: task });
  if (!('value' in started)) return started.ran ? { state: 'unknown' } : refused(started.words);
  const { status, body } = started.value;
  if (status >= 500) return { state: 'unknown' };
  if (status !== 200) return refusal(started.value);
  return typeof body.session_id === 'string' && /^\w+$/.test(body.session_id)
    ? { state: 'started', task: body.session_id }
    : { state: 'changed' };
}
