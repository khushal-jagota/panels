import { afterEach, expect, test, vi } from 'vitest';
import { is_sign_in_error } from './sign_in_error.ts';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import type { AnyMessage, ContentBlock } from '@agentclientprotocol/sdk/unstable';
import { parse_backend_instance_id } from '../core/identity.ts';
import { ChildProcesses, OneShotChildren } from '../../lifecycle/owned_processes.ts';
import {
  AgentMessageCompleted,
  AgentMessageDelta,
  BackendStreamEnded,
  BackgroundTaskStarted,
  BackgroundTaskEnded,
  ComposerCatalogReported,
  PermissionAskRaised,
  BackendSpawnFailed,
  SessionLoadFailed,
  NativeTimersReported,
  NeedsRebind,
  PermissionAnswerWriteFailed,
  PromptAttachmentUnsupported,
  PromptWriteFailed,
  PromptWriteRefused,
  TokenUsageReported,
  ToolCallFinished,
  TurnEnded,
  UserInputAnswerWriteFailed,
  UserInputFailed,
  UserInputRequested,
} from '../../conversation/backends/contracts.ts';
import type {
  BackendEventSink,
  BackendEventValue,
  TurnToken,
} from '../../conversation/backends/contracts.ts';
import {
  ConversationAccess,
  PromptDeliveryMode,
  ResolvedConversationStart,
} from '../../conversation/contracts.ts';
import {
  MessageFile,
  MessageImage,
  MessageText,
  text_message_content,
} from '../../conversation/message_content.ts';
import type { MessagePiece } from '../../conversation/message_content.ts';
import type { ConversationMessageFiles } from '../../conversation/message_files.ts';
import { UserInputAnswer } from '../../conversation/events.ts';
import { uncontained_worker_supervision } from '../testing/uncontained_supervision.ts';
import { failure_detail } from '../../executor/machine/failure_detail.ts';
import { AcpBackendChild } from './child.ts';
import { AcpClient, AcpLauncher, type AcpHandlers } from './client.ts';
import { OPEN_TOOL_CALL_SILENCE_LIMITS } from './configuration.ts';
import type { AcpFlavor } from './flavor.ts';
import { acp_home_key } from './home_key.ts';
import { copilot_driver } from '../copilot/driver.ts';
import { oh_my_pi_elicitation } from '../oh_my_pi/elicitation.ts';
import { session_models } from '../hermes_agent/runtime.ts';
import { name_chatgpt_limit } from '../core/chatgpt_limit.ts';
import { antigravity_schedules_native_timer } from '../antigravity/runtime/background_work.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
type Answer = { result: unknown } | { error: { code: number; message: string } } | null;
const SESSION = 'scripted-session';
const MODEL_OPTION = (current: string, values: readonly string[]) => ({
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: current,
  options: values.map((value) => ({ value, name: value })),
});
const EFFORT_OPTION = (current: string, values: readonly string[]) => ({
  id: 'thought_level',
  name: 'Thinking Level',
  category: 'thought_level',
  type: 'select',
  currentValue: current,
  options: values.map((value) => ({ value, name: value })),
});
const NEW_SESSION = {
  sessionId: SESSION,
  configOptions: [MODEL_OPTION('family', ['family'])],
};
function scripted(
  flavor_hooks: Partial<AcpFlavor>,
  answer: (method: string, params: unknown) => Answer,
  options: {
    hold_prompt_write?: Promise<void>;
    publication?: () => Promise<void>;
    start_agent_turn?: BackendEventSink['start_agent_turn'];
    message_files?: ConversationMessageFiles;
  } = {},
) {
  let callbacks!: AcpHandlers;
  let input!: ReadableStreamDefaultController<AnyMessage>;
  const writes: AnyMessage[] = [];
  const events: BackendEventValue[] = [];
  const tokens: (TurnToken | null)[] = [];
  const ended = Promise.withResolvers<TurnEnded>();
  const flavor: AcpFlavor = {
    label: 'Scripted',
    launch: () => ({ argv: ['scripted'], environment_overrides: [] }),
    ...flavor_hooks,
  };
  vi.spyOn(AcpLauncher.prototype, 'start').mockImplementation(async (_spawn, _start, handlers) => {
    callbacks = handlers!;
    return new AcpClient(
      {
        readable: new ReadableStream<AnyMessage>({
          start(controller) {
            input = controller;
          },
        }),
        writable: new WritableStream<AnyMessage>({
          async write(message) {
            if ('method' in message && message.method === 'session/prompt')
              await options.hold_prompt_write;
            writes.push(message);
            if (!('method' in message) || !('id' in message)) return;
            const reply = answer(message.method, 'params' in message ? message.params : undefined);
            if (reply !== null)
              queueMicrotask(() => input.enqueue({ jsonrpc: '2.0', id: message.id, ...reply }));
          },
        }),
      },
      handlers,
    );
  });
  vi.spyOn(AcpLauncher.prototype, 'stop').mockResolvedValue();
  vi.spyOn(AcpLauncher.prototype, 'standard_error_tail').mockReturnValue(null);
  const resolved = new ResolvedConversationStart({
    conversation_id: 'scripted',
    backend_key: parse_backend_instance_id('scripted'),
    model: 'family',
    reasoning_effort: null,
    role_materials: null,
    workspace_folder: '/scripted',
    access: ConversationAccess.full,
  });
  const child_processes = new ChildProcesses();
  const child = new AcpBackendChild(
    flavor,
    {
      child_processes,
      worker_supervision: uncontained_worker_supervision(new OneShotChildren(child_processes)),
    },
    {
      resolved_start: resolved,
      event_sink: {
        start_agent_turn: options.start_agent_turn,
        async report(_turn, event) {
          tokens.push(_turn);
          events.push(event);
          if (event instanceof TurnEnded) {
            ended.resolve(event);
            await options.publication?.();
          }
        },
      },
      message_files: options.message_files ?? ({} as ConversationMessageFiles),
    },
  );
  const requests = (method: string) =>
    writes.filter((message) => 'method' in message && message.method === method);
  return {
    child,
    get callbacks() {
      return callbacks;
    },
    resolved,
    writes,
    events,
    tokens,
    ended: ended.promise,
    requests,
    reply(method: string, outcome: NonNullable<Answer>) {
      const request = requests(method).at(-1);
      if (!request || !('id' in request)) throw new Error(`no ${method} request`);
      input.enqueue({ jsonrpc: '2.0', id: request.id, ...outcome });
    },
    update(update: Record<string, unknown>, sessionId: string = SESSION) {
      input.enqueue({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update },
      });
    },
    ask(
      tool_call_id: string,
      paths: string[] = [tool_call_id],
      sessionId: string = SESSION,
      id = `ask-${tool_call_id}`,
    ) {
      input.enqueue({
        jsonrpc: '2.0',
        id,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: {
            toolCallId: tool_call_id,
            title: 'Edit file',
            kind: 'edit',
            locations: paths.map((path) => ({ path })),
          },
          options: [
            { optionId: 'plan_bypass', name: 'Continue', kind: 'allow_once' },
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        },
      });
    },
    /** The agent raises an interactive form over `elicitation/create`. Its request id is `elicit-<label>`. */
    elicit(label: string, requestedSchema: Record<string, unknown>, sessionId: string = SESSION) {
      input.enqueue({
        jsonrpc: '2.0',
        id: `elicit-${label}`,
        method: 'elicitation/create',
        params: { sessionId, mode: 'form', message: 'A question', requestedSchema },
      });
    },
    end() {
      input.close();
    },
    break_output() {
      input.error(new Error('the output read failed'));
    },
    prompt(
      text = 'hello',
      selection_change: { model: string; reasoning_effort: string | null } | null = null,
      turn_number = 1,
    ) {
      const content = text_message_content(text);
      return child.write_prompt({ conversation_id: 'scripted', turn_number }, content, {
        sender_label: 'Owner',
        sender_content: content,
        mode: PromptDeliveryMode.queue,
        selection_change,
      });
    },
  };
}
const ordinary = (method: string): Answer =>
  method === 'session/prompt'
    ? null
    : {
        result:
          method === 'initialize'
            ? { protocolVersion: 1 }
            : method === 'session/new'
              ? NEW_SESSION
              : { configOptions: NEW_SESSION.configOptions },
      };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const turn_ended = (peer: ReturnType<typeof scripted>) =>
  peer.events.some((event) => event instanceof TurnEnded);
/** The responses this child wrote back for the agent request `id` (a response carries no method). */
const responses_to = (peer: ReturnType<typeof scripted>, id: string) =>
  peer.writes.filter((message) => !('method' in message) && 'id' in message && message.id === id);
const cancelled_reply = (peer: ReturnType<typeof scripted>, id: string) =>
  responses_to(peer, id).some(
    (message) =>
      (message as { result?: { outcome?: { outcome?: string } } }).result?.outcome?.outcome ===
      'cancelled',
  );
// The pinned askDialog shape, as Oh My Pi sends it.
const SUPPORTED_FORM = {
  type: 'object',
  properties: {
    q0: {
      type: 'string',
      title: 'Pick a branch',
      description: 'Deploy',
      oneOf: [
        { const: 'main', title: 'main', description: 'The released branch' },
        { const: 'dev', title: 'dev' },
      ],
      default: 'main',
    },
    q0__other: { type: 'string', title: 'Other (type your own)' },
  },
};
const with_companion = (rule: Record<string, unknown>) => ({
  ...SUPPORTED_FORM,
  properties: {
    ...SUPPORTED_FORM.properties,
    q0__other: { ...SUPPORTED_FORM.properties.q0__other, ...rule },
  },
});
// Plan approval's bare enum, and rules that the SDK parser drops or that Regular Staff cannot honor.
const UNSUPPORTED_FORMS = {
  plan: {
    type: 'object',
    properties: { value: { type: 'string', enum: ['Approve and execute', 'Refine plan'] } },
  },
  const: with_companion({ const: 'b' }),
  pattern: with_companion({ pattern: '^xyz$' }),
  required: { ...SUPPORTED_FORM, required: ['q0'] },
};
const answer_to = (value: string) => [new UserInputAnswer({ question_id: 'q0', answers: [value] })];
const latest_input_request = (peer: ReturnType<typeof scripted>) =>
  [...peer.events]
    .reverse()
    .find((event): event is UserInputRequested => event instanceof UserInputRequested)?.request;
const elicit_reply = (peer: ReturnType<typeof scripted>, label: string) =>
  (responses_to(peer, `elicit-${label}`).at(-1) as { result?: Record<string, unknown> } | undefined)
    ?.result;
const client_elicitation = (peer: ReturnType<typeof scripted>) =>
  (peer.requests('initialize')[0] as { params: { clientCapabilities?: { elicitation?: unknown } } })
    .params.clientCapabilities?.elicitation;

// A moved Manager home must send the retained session and the relocated path in one request.
test('a relocated session keeps agent defaults and requests rebind if the agent exits while idle', async () => {
  const peer = scripted({ use_agent_defaults: true }, (method) =>
    method === 'session/load' ? { result: {} } : ordinary(method),
  );
  const start = new ResolvedConversationStart({
    ...peer.resolved,
    workspace_folder: '/private/files/managers/m_manager',
  });
  try {
    await peer.child.start(start, { vendor_session_cursor: SESSION });
    expect(peer.requests('session/load')).toMatchObject([
      { params: { sessionId: SESSION, cwd: start.workspace_folder } },
    ]);
    expect(peer.requests('session/new')).toEqual([]);
    await peer.prompt();
    expect(peer.requests('session/set_config_option')).toEqual([]);
    peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
    await peer.ended;
    peer.end();
    await tick();
    const refused = await peer.prompt('next', null, 2).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(NeedsRebind);
    expect((refused as NeedsRebind).failed_child_recovery).toBe(true);
    expect(peer.requests('session/prompt')).toHaveLength(1);
  } finally {
    await peer.child.stop();
  }
});

// Risk: the wire fails for a reason other than the agent dying while the prompt's write is in the
// stream. The agent may already have the prompt, so a rebind would send it twice.
test('a prompt whose write began when the wire failed is not handed to a fresh child', async () => {
  const held = Promise.withResolvers<void>();
  const peer = scripted({}, ordinary, { hold_prompt_write: held.promise });
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  const prompt = peer.prompt().catch((error: unknown) => error);
  await tick();
  peer.break_output();
  const failure = await prompt;
  expect(failure).toBeInstanceOf(PromptWriteFailed);
  expect(failure).not.toBeInstanceOf(NeedsRebind);
  held.resolve();
  await peer.child.stop();
});

// Risk: a model's effort is set against the previous model's options, or before the model.
test('start sets the model, then the effort the new model offers', async () => {
  const blocked = scripted({ allow_default: () => false }, ordinary);
  await expect(
    blocked.child.start(new ResolvedConversationStart({ ...blocked.resolved, model: '' }), {
      vendor_session_cursor: null,
    }),
  ).rejects.toThrow('Choose a model first');
  expect(blocked.requests('session/prompt')).toEqual([]);
  const named = scripted({ allow_default: () => false }, ordinary);
  await named.child.start(named.resolved, { vendor_session_cursor: null });
  await named.child.stop();
  const fresh = scripted({}, ordinary);
  await fresh.child.start(new ResolvedConversationStart({ ...fresh.resolved, model: '' }), {
    vendor_session_cursor: null,
  });
  expect(fresh.child.default_model_ids).toEqual(['family']);
  expect(fresh.requests('session/set_config_option')).toEqual([]);
  await fresh.child.stop();
  const peer = scripted({}, (method) => {
    if (method === 'session/new')
      return {
        result: { sessionId: SESSION, configOptions: [MODEL_OPTION('plain', ['plain', 'deep'])] },
      };
    if (method === 'session/set_config_option')
      return {
        result: {
          configOptions: [
            MODEL_OPTION('deep', ['plain', 'deep']),
            EFFORT_OPTION('medium', ['medium', 'xhigh']),
          ],
        },
      };
    return ordinary(method);
  });
  const start = new ResolvedConversationStart({
    ...peer.resolved,
    model: 'deep',
    reasoning_effort: 'xhigh',
  });
  await peer.child.start(start, { vendor_session_cursor: null });
  expect(
    peer
      .requests('session/set_config_option')
      .map((message) => 'params' in message && message.params),
  ).toEqual([
    { configId: 'model', sessionId: SESSION, value: 'deep' },
    { configId: 'thought_level', sessionId: SESSION, value: 'xhigh' },
  ]);
  await peer.child.stop();
});

// A refused effort must restore the model or retire the child with the original error.
test('a refused effort rolls back the model or requires a fresh child', async () => {
  const options = (model: string) => [
    MODEL_OPTION(model, ['plain', 'deep']),
    EFFORT_OPTION('medium', ['medium']),
  ];
  for (const can_restore of [true, false]) {
    const peer = scripted({}, (method, params) => {
      if (method === 'session/new')
        return { result: { sessionId: SESSION, configOptions: options('plain') } };
      if (method !== 'session/set_config_option') return ordinary(method);
      const { configId, value } = params as { configId: string; value: string };
      if (configId === 'thought_level')
        return { error: { code: -32602, message: `${value} is not offered` } };
      return value === 'deep' || can_restore
        ? { result: { configOptions: options(value) } }
        : { error: { code: -32602, message: 'the model cannot change now' } };
    });
    await peer.child.start(new ResolvedConversationStart({ ...peer.resolved, model: 'plain' }), {
      vendor_session_cursor: null,
    });
    const refused = await peer
      .prompt('hello', { model: 'deep', reasoning_effort: 'xhigh' })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PromptWriteRefused);
    expect((refused as Error).message).toBe('xhigh is not offered');
    expect(peer.requests('session/set_config_option')).toMatchObject([
      { params: { configId: 'model', value: 'deep' } },
      { params: { configId: 'thought_level', value: 'xhigh' } },
      { params: { configId: 'model', value: 'plain' } },
    ]);
    if (!can_restore) {
      const next = await peer.prompt().catch((error: unknown) => error);
      expect(next).toBeInstanceOf(NeedsRebind);
      expect((next as NeedsRebind).failed_child_recovery).toBe(true);
    }
    expect(peer.requests('session/prompt')).toHaveLength(0);
    await peer.child.stop();
  }
});

// An empty load is a valid ACP reply even when the requested Hermes session is gone.
test('Hermes requires exact session provenance before it can select a model, and starts only in its mode', async () => {
  const loaded = (id: string) => ({
    _meta: { hermes: { sessionProvenance: { acpSessionId: SESSION, currentHermesSessionId: id } } },
    models: { currentModelId: 'plain', availableModels: [{ modelId: 'other', name: 'Other' }] },
  });
  for (const id of [null, 'other', SESSION]) {
    const peer = scripted({ session_models, session_mode: ({ mode }) => mode }, (method) =>
      method === 'session/load' ? { result: id === null ? {} : loaded(id) } : ordinary(method),
    );
    const start = peer.child.start(peer.resolved, { vendor_session_cursor: SESSION });
    if (id === SESSION) {
      await start;
      expect(peer.requests('session/set_model')).toMatchObject([
        { params: { sessionId: SESSION, modelId: 'family' } },
      ]);
    } else {
      await expect(start).rejects.toThrow('could not confirm the requested session');
      expect(peer.requests('session/set_model')).toEqual([]);
    }
    expect(peer.requests('session/new')).toEqual([]);
    await peer.child.stop();
  }
  // An agent that stays in another mode can do more than the User chose.
  for (const takes_it of [true, false]) {
    const peer = scripted({ session_mode: ({ mode }) => mode }, (method) =>
      method !== 'session/set_mode'
        ? ordinary(method)
        : takes_it
          ? { result: {} }
          : { error: { code: -32602, message: 'unknown mode' } },
    );
    const start = peer.child.start(
      new ResolvedConversationStart({ ...peer.resolved, mode: 'accept_edits' }),
      { vendor_session_cursor: null },
    );
    if (takes_it) await start;
    else await expect(start).rejects.toThrow('did not take the mode that you chose');
    expect(peer.requests('session/set_mode')).toMatchObject([
      { params: { sessionId: SESSION, modeId: 'accept_edits' } },
    ]);
    await peer.child.stop();
  }
});

// Hook requires_sign_in. Risk: a signed-out agent reads as a lost session (retried forever) or
// as an unexplained failure, or the key of the home reaches more than the process of the agent.
test('a signed-out agent fails its start and its prompt with the flavor sign-in text', async () => {
  const requires_sign_in = (error: unknown) =>
    is_sign_in_error(error) ? 'Scripted is not signed in.' : null;
  const signed_out = { error: { code: -32000, message: 'Authentication required' } };
  const at_start = scripted({ requires_sign_in }, (method) =>
    method === 'session/new' ? signed_out : ordinary(method),
  );
  const failure = await at_start.child
    .start(at_start.resolved, { vendor_session_cursor: null })
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(BackendSpawnFailed);
  const signed_out_text =
    'Scripted is not signed in. Or sign in from Settings → Backends in Regular Staff.';
  expect((failure as Error).message).toBe(signed_out_text);
  // An agent that takes its secret as a message gets it before the session opens, or does not start.
  const message = { methodId: 'key', _meta: { 'api-key': 'invented' } };
  const with_key = scripted({ sign_in: async () => message }, (method) =>
    method === 'authenticate' ? { result: {} } : ordinary(method),
  );
  await with_key.child.start(with_key.resolved, { vendor_session_cursor: null });
  expect(with_key.requests('authenticate')).toMatchObject([{ params: message }]);
  await with_key.child.stop();
  // The agent repeats the secret at its sign-in, at its session or at its model.
  for (const refused of ['authenticate', 'session/new', 'session/set_config_option']) {
    const repeats = scripted({ sign_in: async () => message }, (method) =>
      method === refused
        ? { error: { code: -32602, message: 'invalid params: invented' } }
        : method === 'authenticate'
          ? { result: {} }
          : ordinary(method),
    );
    vi.spyOn(AcpLauncher.prototype, 'standard_error_tail').mockReturnValue('got invented');
    const error = await repeats.child
      .start(new ResolvedConversationStart({ ...repeats.resolved, model: 'other' }), {
        vendor_session_cursor: null,
      })
      .catch((failed: unknown) => failed);
    expect(error).toBeInstanceOf(
      refused === 'authenticate' ? BackendSpawnFailed : SessionLoadFailed,
    );
    expect(failure_detail(error)).toContain('Scripted');
    expect(failure_detail(error)).not.toContain('invented');
  }
  const without_key = scripted(
    { sign_in: () => Promise.reject(new Error('It needs a new key.')) },
    ordinary,
  );
  await expect(
    without_key.child.start(without_key.resolved, { vendor_session_cursor: null }),
  ).rejects.toThrow('It needs a new key.');
  expect(without_key.requests('session/new')).toEqual([]);
  // The same code for a session that is gone is no sign-in failure.
  const gone = scripted({ requires_sign_in }, (method) =>
    method === 'session/load'
      ? { error: { code: -32000, message: 'Session saved not found' } }
      : ordinary(method),
  );
  await expect(
    gone.child.start(gone.resolved, { vendor_session_cursor: 'saved' }),
  ).rejects.toBeInstanceOf(SessionLoadFailed);
  vi.restoreAllMocks();
  const mid_session = scripted({ requires_sign_in }, ordinary);
  await mid_session.child.start(mid_session.resolved, { vendor_session_cursor: null });
  await mid_session.prompt();
  mid_session.reply('session/prompt', signed_out);
  const ended = await mid_session.ended;
  expect([ended.ending, ended.error_summary]).toEqual(['failed', signed_out_text]);
  await mid_session.child.stop();
  // The last answer of OpenCode 2.6.7 at the limit of ChatGPT, from a trial with a stand-in.
  const limited = scripted({ requires_sign_in }, ordinary);
  await limited.child.start(limited.resolved, { vendor_session_cursor: null });
  await limited.prompt();
  const limit_reached =
    'Internal error: ChatGPT usage limit reached. Check ChatGPT Settings → Usage for details.';
  limited.reply('session/prompt', {
    error: {
      code: -32603,
      message: limit_reached,
    },
  });
  expect(await limited.ended).toMatchObject({
    ending: 'failed',
    error_summary: name_chatgpt_limit(limit_reached),
    sign_in_needed: false,
  });
  expect(name_chatgpt_limit(limit_reached)).toMatch(/^ChatGPT's usage limit is reached\. /);
  await limited.child.stop();
  vi.restoreAllMocks();
  // With the key of the home, only the process gets the key, and the words send nobody to a
  // sign-in on this machine.
  let key: string | null = 'invented-key';
  const home_key = acp_home_key(copilot_driver, {
    command: 'print',
    args: [],
    state: 'signed_in',
    check: async () => 'signed_in',
    secret: async () => key,
  })!;
  const refused = scripted({ requires_sign_in, home_key }, (method) =>
    method === 'session/new' ? signed_out : ordinary(method),
  );
  await expect(
    refused.child.start(refused.resolved, { vendor_session_cursor: null }),
  ).rejects.toThrow(home_key.refused);
  expect(vi.mocked(AcpLauncher.prototype.start).mock.calls[0]![0].environment).toMatchObject({
    COPILOT_GITHUB_TOKEN: 'invented-key',
  });
  expect(JSON.stringify([refused.resolved, refused.writes, refused.events])).not.toContain(key);
  // A key that ends during the work: the running process cannot take the new one.
  const refused_later = scripted({ requires_sign_in, home_key }, ordinary);
  await refused_later.child.start(refused_later.resolved, { vendor_session_cursor: null });
  await refused_later.prompt();
  refused_later.reply('session/prompt', signed_out);
  expect(await refused_later.ended).toMatchObject({
    error_summary: home_key.refused,
    sign_in_needed: true,
    child_disposition: 'broken',
  });
  await refused_later.child.stop();
  key = null;
  const ended_key = scripted({ home_key }, ordinary);
  await expect(
    ended_key.child.start(ended_key.resolved, { vendor_session_cursor: null }),
  ).rejects.toThrow('needs a new key');
  expect(ended_key.writes).toEqual([]);
});

// The outcome watch must be taken before the prompt reaches the agent, or a fast failure is
// already in its baseline.
test('an end_turn the outcome watch reads as failed ends the turn failed and reusable', async () => {
  const LIMIT = { resets_at: null, this_model_only: false };
  const order: string[] = [];
  let peer!: ReturnType<typeof scripted>;
  peer = scripted(
    {
      watch_prompt_outcome(session_id) {
        order.push(`watch ${session_id} after ${peer.requests('session/prompt').length} prompts`);
        return { failure: async () => ({ text: 'quota reached', account_limit: LIMIT }) };
      },
    },
    ordinary,
  );
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  await peer.prompt();
  peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
  const ended = await peer.ended;
  expect([ended.ending, ended.error_summary, ended.child_disposition]).toEqual([
    'failed',
    'quota reached',
    'reusable',
  ]);
  expect(ended.account_limit).toEqual(LIMIT);
  expect(order).toEqual([`watch ${SESSION} after 0 prompts`]);
  await peer.child.stop();
});

// Hook prompt_inactivity_timeout_ms. Risks: a hung agent holds the conversation forever; a person
// answering slowly, or the tool they just allowed, is killed for silence; a tool call the agent
// never closes turns the limit off; the hung child takes the next prompt.
test('a silent agent fails its turn and its child; an allowed tool call holds the clock for a bounded time', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const peer = scripted({ prompt_inactivity_timeout_ms: 1000 }, ordinary);
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  await peer.prompt();
  peer.ask('notes');
  await vi.advanceTimersByTimeAsync(5000);
  expect(turn_ended(peer)).toBe(false);
  expect(await peer.child.answer_permission_ask('notes:1', 'allow')).toBe('applied');
  await vi.advanceTimersByTimeAsync(OPEN_TOOL_CALL_SILENCE_LIMITS * 1000);
  expect(turn_ended(peer)).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(turn_ended(peer)).toBe(true);
  const ended = await peer.ended;
  expect([ended.ending, ended.child_disposition]).toEqual(['failed', 'broken']);
  expect(ended.error_summary).toContain(
    `sent nothing for ${OPEN_TOOL_CALL_SILENCE_LIMITS + 1} seconds`,
  );
  expect(peer.requests('$/cancel_request')).toHaveLength(1);
  await expect(peer.prompt()).rejects.toBeInstanceOf(NeedsRebind);
  await peer.child.stop();
});

// Risks: a tool call that arrives already finished after its ask was allowed stays open, holding
// the silence clock and finishing a second time at turn end; a refused ask holds the clock for a
// tool that never runs and finishes a tool call that was never shown.
test('a tool call is open only while the agent runs it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const peer = scripted({ prompt_inactivity_timeout_ms: 1000 }, ordinary);
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  await peer.prompt();
  peer.ask('allowed', ['/work/notes.txt']);
  await tick();
  expect(peer.events.find((event) => event instanceof PermissionAskRaised)?.ask).toMatchObject({
    detail: 'Access: edit\nFile: /work/notes.txt',
    options: [
      { option_id: 'plan_bypass', option_kind: 'allow_plan_bypass' },
      { option_id: 'allow', option_kind: 'allow_once' },
      { option_id: 'deny', option_kind: 'reject_once' },
    ],
  });
  expect(await peer.child.answer_permission_ask('allowed:1', 'invented')).toBe('refused');
  expect(await peer.child.answer_permission_ask('allowed:1', 'allow')).toBe('applied');
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'allowed',
    title: 'Edit allowed',
    status: 'completed',
  });
  peer.ask('denied', []);
  await tick();
  expect(peer.events.findLast((event) => event instanceof PermissionAskRaised)?.ask).toMatchObject({
    detail: expect.stringContaining('did not specify a target'),
    options: [{ option_id: 'deny' }],
    withheld_options: [
      { option_id: 'plan_bypass', option_kind: 'allow_plan_bypass' },
      { option_id: 'allow', option_kind: 'allow_once' },
    ],
  });
  expect(await peer.child.answer_permission_ask('denied:2', 'invented')).toBe('refused');
  expect(await peer.child.answer_permission_ask('denied:2', 'deny')).toBe('applied');
  await vi.advanceTimersByTimeAsync(1000);
  const ended = await peer.ended;
  expect(ended.ending).toBe('failed');
  expect(peer.events.filter((event) => event instanceof ToolCallFinished)).toMatchObject([
    { tool_call_id: 'allowed', tool_call_status: 'completed' },
  ]);
  await peer.child.stop();
});

// Risk: idle ACP activity and asks disappeared. The existing peer only proved prompted turns.
// One in-memory peer proves admission, shared ownership, and an explicit truthful ending.
test('unsolicited ACP activity and permission share an admitted turn until explicit cancellation', async () => {
  const token = { conversation_id: 'scripted', turn_number: 2 };
  const start_agent_turn = vi.fn(async (_reason: string, _signal?: AbortSignal) => token);
  const peer = scripted(
    {
      schedules_native_timer: antigravity_schedules_native_timer,
      elicitation: oh_my_pi_elicitation,
    },
    (method) =>
      method === 'initialize'
        ? {
            result: {
              protocolVersion: 1,
              agentCapabilities: { sessionCapabilities: { systemPrompt: {} } },
            },
          }
        : ordinary(method),
    { start_agent_turn },
  );
  const notice = { text: 'Fresh checkout', delivered: vi.fn() };
  await peer.child.start(peer.resolved, { vendor_session_cursor: null, notice });
  // The form capability is advertised because this flavor opts in.
  expect(client_elicitation(peer)).toEqual({ form: {} });
  expect(peer.requests('session/new')).toMatchObject([
    {
      params: { systemPrompt: { mode: 'append', content: [{ type: 'text', text: notice.text }] } },
    },
  ]);
  expect(notice.delivered).toHaveBeenCalledOnce();
  peer.update({ sessionUpdate: 'usage_update', used: 12, size: 100 });
  peer.update({ sessionUpdate: 'available_commands_update', availableCommands: [] });
  // An update or ask for another session on this one wire reaches nothing: not this turn, the
  // catalog, a native timer or approvals. A subagent or an unrelated session cannot speak here, and
  // its ask is cancelled once. The bound session below still speaks and asks, so progress is kept.
  const other = 'other-session';
  peer.update(
    {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'leak', description: '' }],
    },
    other,
  );
  peer.update(
    { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'not mine' } },
    other,
  );
  // A call that would schedule a native timer on the bound session: from another session it does not.
  peer.update(
    {
      sessionUpdate: 'tool_call',
      status: 'in_progress',
      toolCallId: 'other-timer',
      title: 'Run schedule',
      kind: 'other',
      rawInput: { CronExpression: '* * * * *', IsDaemon: true, Prompt: 'FIRE' },
    },
    other,
  );
  peer.ask('other-edit', ['other-edit'], other);
  // Exactly one response, and it is the cancellation; the ask reaches no approval.
  await vi.waitFor(() => expect(responses_to(peer, 'ask-other-edit')).toHaveLength(1));
  expect(cancelled_reply(peer, 'ask-other-edit')).toBe(true);
  await tick();
  expect(start_agent_turn).not.toHaveBeenCalled();
  // The bound session's own empty command update is published; the other session's never is.
  expect(
    peer.events
      .filter((event): event is ComposerCatalogReported => event instanceof ComposerCatalogReported)
      .flatMap((event) => event.composer_catalog.map((entry) => entry.display_text)),
  ).not.toContain('/leak');
  expect(peer.events.some((event) => event instanceof NativeTimersReported)).toBe(false);
  expect(peer.events.some((event) => event instanceof PermissionAskRaised)).toBe(false);
  peer.update({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'I woke up.' },
  });
  peer.update({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'Next step' },
  });
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'edit',
    title: 'Edit',
    status: 'in_progress',
  });
  peer.ask('edit');
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof PermissionAskRaised)).toBe(true),
  );
  expect(start_agent_turn).toHaveBeenCalledOnce();
  expect(start_agent_turn.mock.calls[0]?.[0]).toBe('Scripted sent activity without a prompt');
  expect(peer.requests('session/prompt')).toHaveLength(0);
  expect(turn_ended(peer)).toBe(false);
  // Usage checkpoints unsolicited output before Stop revokes in-turn callbacks. It does
  // not claim that the native turn ended, and Stop must not duplicate the persisted text.
  peer.update({ sessionUpdate: 'usage_update', used: 30, size: 100 });
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof AgentMessageCompleted)).toBe(true),
  );
  expect(turn_ended(peer)).toBe(false);
  expect(start_agent_turn).toHaveBeenCalledOnce();
  await peer.child.answer_permission_ask('edit:1', 'deny');
  // Questions share the same admitted turn. The first surfaces as a declinable user-input request,
  // never a permission, and carries the decoded form. An answer that does not fit is refused and
  // leaves it open; a fitting answer accepts and carries the content back, and the turn runs on.
  peer.elicit('one', SUPPORTED_FORM);
  await vi.waitFor(() =>
    expect(peer.events.filter((event) => event instanceof UserInputRequested)).toHaveLength(1),
  );
  const first = latest_input_request(peer)!;
  expect(first.can_decline).toBe(true);
  expect(first.questions.map((question) => question.question)).toEqual(['Pick a branch']);
  expect(
    await peer.child.answer_user_input(first.request_id, [
      new UserInputAnswer({ question_id: 'q0', answers: ['main', 'extra'] }),
    ]),
  ).toBe('refused');
  expect(responses_to(peer, 'elicit-one')).toHaveLength(0);
  expect(await peer.child.answer_user_input(first.request_id, answer_to('dev'))).toBe('applied');
  expect(elicit_reply(peer, 'one')).toEqual({ action: 'accept', content: { q0: 'dev' } });
  expect(turn_ended(peer)).toBe(false);
  // A second question is declined: the whole request is refused to the agent, distinct from Stop,
  // and the turn still runs.
  peer.elicit('two', SUPPORTED_FORM);
  await vi.waitFor(() =>
    expect(peer.events.filter((event) => event instanceof UserInputRequested)).toHaveLength(2),
  );
  expect(await peer.child.decline_user_input(latest_input_request(peer)!.request_id)).toBe(
    'applied',
  );
  expect(elicit_reply(peer, 'two')).toEqual({ action: 'decline' });
  expect(turn_ended(peer)).toBe(false);
  // Typed words go back in their own field.
  peer.elicit('typed', SUPPORTED_FORM);
  await vi.waitFor(() =>
    expect(peer.events.filter((event) => event instanceof UserInputRequested)).toHaveLength(3),
  );
  await peer.child.answer_user_input(latest_input_request(peer)!.request_id, answer_to('hotfix'));
  expect(elicit_reply(peer, 'typed')).toEqual({
    action: 'accept',
    content: { q0__other: 'hotfix' },
  });
  // An unsupported form is cancelled through the real SDK parser, and opens no question.
  for (const [name, form] of Object.entries(UNSUPPORTED_FORMS)) {
    peer.elicit(name, form);
    await vi.waitFor(() => expect(elicit_reply(peer, name)).toEqual({ action: 'cancel' }));
  }
  expect(peer.events.filter((event) => event instanceof UserInputFailed)).toHaveLength(
    Object.keys(UNSUPPORTED_FORMS).length,
  );
  // The last question is left open; Stop cancels it — never an answer and never a decline — while
  // no question ever became a permission ask (the only permission was the edit above).
  peer.elicit('three', SUPPORTED_FORM);
  await vi.waitFor(() =>
    expect(peer.events.filter((event) => event instanceof UserInputRequested)).toHaveLength(4),
  );
  expect(peer.events.filter((event) => event instanceof PermissionAskRaised)).toHaveLength(1);
  await peer.child.cancel_running_turn();
  expect(elicit_reply(peer, 'three')).toEqual({ action: 'cancel' });
  expect((await peer.ended).ending).toBe('interrupted');
  expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(1);
  expect(peer.events.filter((event) => event instanceof AgentMessageCompleted)).toEqual([
    new AgentMessageCompleted({ content: text_message_content('I woke up.') }),
  ]);
  expect(peer.tokens.filter((value) => value !== null).every((value) => value === token)).toBe(
    true,
  );
  await peer.child.stop();
  // One id on two open requests is ambiguous in either order. Neither gets a reply, so no late
  // answer can grant the other, and the turn ends once instead of holding a dead ask.
  for (const order of ['form then permission', 'permission then form']) {
    const reuse = scripted({ elicitation: oh_my_pi_elicitation }, ordinary, { start_agent_turn });
    await reuse.child.start(reuse.resolved, { vendor_session_cursor: null });
    reuse.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } });
    const raise = [
      () => reuse.elicit('same', SUPPORTED_FORM),
      () => reuse.ask('same', ['same'], SESSION, 'elicit-same'),
    ];
    if (order === 'permission then form') raise.reverse();
    raise[0]!();
    await vi.waitFor(() =>
      expect(
        reuse.events.filter(
          (event) => event instanceof UserInputRequested || event instanceof PermissionAskRaised,
        ),
      ).toHaveLength(1),
    );
    raise[1]!();
    expect((await reuse.ended).ending).toBe('failed');
    await expect(reuse.child.answer_permission_ask('same:1', 'allow')).rejects.toThrow('same:1');
    await expect(reuse.child.answer_user_input('elicit:1', answer_to('dev'))).rejects.toThrow(
      'elicit:1',
    );
    await tick();
    expect(responses_to(reuse, 'elicit-same')).toEqual([]);
    expect(reuse.events.filter((event) => event instanceof TurnEnded)).toHaveLength(1);
    await reuse.child.stop();
  }
});

// Risk: an agy timer neither kept its child nor met the Ticket rule, its end started a turn, or
// its fires joined one open turn until silence retired the child (agy sends no run end). Shapes from recorded agy 1.5.30 runs: the schedule call stays in progress
// while the schedule lives, a fire is plain activity, and the call completes when the schedule ends.
test('an open schedule call keeps a timer, each quiet fire is its own turn, and its end frees it', async () => {
  let number = 1;
  const start_agent_turn = vi.fn(
    async (_reason: string, _signal?: AbortSignal, _options?: { native_timer: boolean }) => ({
      conversation_id: 'scripted',
      turn_number: ++number,
    }),
  );
  const quiet = 40;
  const peer = scripted(
    { schedules_native_timer: antigravity_schedules_native_timer, agent_turn_quiet_end_ms: quiet },
    ordinary,
    { start_agent_turn },
  );
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  const timers = () =>
    peer.events
      .filter((event) => event instanceof NativeTimersReported)
      .map((event) => event.timers_can_fire);
  const endings = () =>
    peer.events
      .filter((event) => event instanceof TurnEnded)
      .map((event) => `${event.ending}/${event.child_disposition}`);
  const schedule = {
    toolCallId: 'schedule',
    title: 'Run schedule',
    kind: 'other' as const,
    rawInput: { CronExpression: '* * * * *', IsDaemon: true, Prompt: 'Write FIRED' },
  };
  // A sub-agent launch also has a Prompt. It is no timer, and while it runs the turn stays open.
  const subagent = {
    toolCallId: 'subagent',
    title: 'Run subagent',
    rawInput: { Prompt: 'Look around', Role: 'Probe', TypeName: 'self' },
  };
  peer.update({ sessionUpdate: 'tool_call', status: 'in_progress', ...subagent });
  peer.update({ sessionUpdate: 'tool_call', status: 'in_progress', ...schedule });
  await vi.waitFor(() => expect(timers()).toEqual([true]));
  expect(start_agent_turn.mock.calls[0]?.[2]).toEqual({ native_timer: false });
  await new Promise((resolve) => setTimeout(resolve, quiet * 3));
  expect(endings()).toEqual([]);
  peer.update({ sessionUpdate: 'tool_call_update', status: 'completed', ...subagent });
  await vi.waitFor(() => expect(endings()).toEqual(['completed/reusable']));

  for (const fire of [1, 2]) {
    peer.update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `FIRED ${fire}` },
    });
    await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledTimes(fire + 1));
    expect(start_agent_turn.mock.calls[fire]?.[2]).toEqual({ native_timer: true });
    await vi.waitFor(() => expect(endings()).toHaveLength(fire + 1));
  }
  expect(endings()).toEqual(Array(3).fill('completed/reusable'));
  expect(
    peer.events
      .filter((event) => event instanceof AgentMessageCompleted)
      .map((event) => JSON.stringify(event.content)),
  ).toEqual([expect.stringContaining('FIRED 1'), expect.stringContaining('FIRED 2')]);
  expect(timers()).toEqual([true, true, true]);

  // agy can send that schedule end twice.
  peer.update({ sessionUpdate: 'tool_call_update', status: 'completed', ...schedule });
  peer.update({ sessionUpdate: 'tool_call_update', status: 'completed', ...schedule });
  await vi.waitFor(() => expect(timers()).toEqual([true, true, true, false]));
  await tick();
  expect(start_agent_turn).toHaveBeenCalledTimes(3);
  await peer.child.stop();
});

// Risk: a busy core can refuse admission. No unowned permission or event can escape that refusal.
test('refused idle admission cancels a permission without inventing a turn', async () => {
  const start_agent_turn = vi.fn(async (): Promise<TurnToken | null> => null);
  const peer = scripted({}, ordinary, { start_agent_turn });
  const notice = { text: 'Fresh checkout', delivered: vi.fn() };
  await peer.child.start(peer.resolved, { vendor_session_cursor: null, notice });
  peer.ask('refused');
  await vi.waitFor(() =>
    expect(peer.writes.some((value) => 'id' in value && value.id === 'ask-refused')).toBe(true),
  );
  expect(peer.writes.at(-1)).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
  expect(
    peer.events.some((event) => event instanceof PermissionAskRaised || event instanceof TurnEnded),
  ).toBe(false);
  // A question with no live turn, from a flavor that never advertised forms, is cancelled once
  // before any admission: it opens no turn (the admission count does not move) and raises neither
  // a user-input request nor a failure, and no form capability was offered for it.
  expect(client_elicitation(peer)).toBeUndefined();
  const admissions = start_agent_turn.mock.calls.length;
  peer.elicit('idle', SUPPORTED_FORM);
  await vi.waitFor(() => expect(responses_to(peer, 'elicit-idle')).toHaveLength(1));
  expect(elicit_reply(peer, 'idle')).toEqual({ action: 'cancel' });
  expect(start_agent_turn.mock.calls.length).toBe(admissions);
  expect(
    peer.events.some(
      (event) => event instanceof UserInputRequested || event instanceof UserInputFailed,
    ),
  ).toBe(false);
  expect(notice.delivered).not.toHaveBeenCalled();
  expect(peer.requests('session/prompt')).toHaveLength(0);
  // A legacy peer has no session instructions. Only an admitted turn can carry them.
  start_agent_turn.mockResolvedValueOnce({ conversation_id: 'scripted', turn_number: 1 });
  peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Wake' } });
  await vi.waitFor(() => expect(notice.delivered).toHaveBeenCalledOnce());
  expect(peer.requests('session/prompt')).toMatchObject([
    { params: { prompt: [{ type: 'text', text: notice.text }] } },
  ]);
  peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
  await peer.ended;
  await peer.child.stop();
});

// ACP has no idle prompt response, so a broken stream must still end an admitted turn once.
test('an unsolicited turn fails when the ACP stream ends', async () => {
  const peer = scripted({}, ordinary, {
    start_agent_turn: async () => ({ conversation_id: 'scripted', turn_number: 2 }),
  });
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Wake' } });
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof AgentMessageDelta)).toBe(true),
  );
  peer.end();
  expect(await peer.ended).toMatchObject({ ending: 'failed', child_disposition: 'broken' });
  expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(1);
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof BackendStreamEnded)).toBe(true),
  );
  expect(peer.tokens.at(-1)).toBe(null);
  await peer.child.stop();
});

// Risk: shutdown can interrupt the core's receipt wait before it admits an unsolicited turn.
test('shutdown cancels pending unsolicited admission', async () => {
  let admission_signal: AbortSignal | undefined;
  const start_agent_turn = vi.fn((_reason: string, signal?: AbortSignal) => {
    admission_signal = signal;
    return new Promise<null>((resolve) =>
      signal?.addEventListener('abort', () => resolve(null), { once: true }),
    );
  });
  const peer = scripted({}, ordinary, { start_agent_turn });
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Wake' } });
  await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledOnce());
  await peer.child.stop();
  expect(admission_signal?.aborted).toBe(true);
  expect(turn_ended(peer)).toBe(false);
});

// Risk: Qwen Code 0.30.0 marks background work with zero-length text chunks after a completed
// reply. Each formerly opened an agent turn that held the session, so the next prompt stayed
// queued and a restart before the quiet end recovered finished work. One synthetic peer proves
// the markers open no turn, so nothing interrupted remains, and the next prompt is not delayed.
test('an empty text chunk opens no turn and delays nothing, and real content still delivers once', async () => {
  {
    const start_agent_turn = vi.fn(async () => ({ conversation_id: 'scripted', turn_number: 2 }));
    const peer = scripted({}, ordinary, { start_agent_turn });
    await peer.child.start(peer.resolved, { vendor_session_cursor: null });
    await peer.prompt();
    peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
    await peer.ended;
    const ended_count = peer.events.filter((event) => event instanceof TurnEnded).length;
    // Both markers of the memory extraction request: its start and, 1,856 ms later, its end.
    // A zero-length thought chunk is metadata in the same way and opens no turn either.
    peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } });
    peer.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '' } });
    peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } });
    await tick();
    expect(start_agent_turn).not.toHaveBeenCalled();
    expect(peer.events.some((event) => event instanceof AgentMessageDelta)).toBe(false);
    expect(peer.events.some((event) => event instanceof AgentMessageCompleted)).toBe(false);
    expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(ended_count);
    // The next prompt writes at once, because no agent turn held the session.
    await peer.prompt('next', null, 2);
    expect(peer.requests('session/prompt')).toHaveLength(2);
    await peer.child.stop();
  }

  // Risk: a zero-length chunk before or between real chunks drops the real content or delivers it
  // twice, or the filter catches whitespace too. A marker must vanish, while real text, whitespace
  // included, still arrives once. Whitespace is content: only the empty string is metadata.
  {
    const start_agent_turn = vi.fn(async () => ({ conversation_id: 'scripted', turn_number: 2 }));
    const peer = scripted({}, ordinary, { start_agent_turn });
    await peer.child.start(peer.resolved, { vendor_session_cursor: null });
    // No turn is open, so the first marker opens none.
    peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } });
    await tick();
    expect(start_agent_turn).not.toHaveBeenCalled();
    peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello' } });
    await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledOnce());
    // A marker inside the open turn delivers nothing. A whitespace chunk is real content.
    peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } });
    peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' ' } });
    peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } });
    await vi.waitFor(() =>
      expect(peer.events.filter((event) => event instanceof AgentMessageDelta)).toHaveLength(3),
    );
    peer.end();
    await peer.ended;
    expect(
      peer.events
        .filter((event) => event instanceof AgentMessageDelta)
        .map((event) => event.text_delta),
    ).toEqual(['Hello', ' ', 'world']);
    expect(peer.events.filter((event) => event instanceof AgentMessageCompleted)).toEqual([
      new AgentMessageCompleted({ content: text_message_content('Hello world') }),
    ]);
    await peer.child.stop();
  }
});

// Risk: an ignored marker resets the turn's silence clock, so a hung agent that emits only markers
// holds the conversation forever. The clock must keep its original deadline.
test('a zero-length chunk during a prompt turn resets no clock', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const peer = scripted({ prompt_inactivity_timeout_ms: 1000 }, ordinary);
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  await peer.prompt();
  await vi.advanceTimersByTimeAsync(500);
  peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } });
  await tick();
  expect(peer.events.some((event) => event instanceof AgentMessageDelta)).toBe(false);
  expect(turn_ended(peer)).toBe(false);
  // The marker did not rearm the clock, so the original deadline still ends the turn.
  await vi.advanceTimersByTimeAsync(500);
  expect(turn_ended(peer)).toBe(true);
  expect((await peer.ended).ending).toBe('failed');
  await expect(peer.prompt('next', null, 2)).rejects.toBeInstanceOf(NeedsRebind);
  await peer.child.stop();
});

// Risk: an async command's tool stays open after its prompt ends. Ordinary finishing formerly
// hid the live task, and its late completion formerly vanished or opened a spurious agent turn.
// Reuse the peer for the prompted-to-background boundary and the late idle completion. The folded
// refusal case shares this background setup: an ACP refusal (fx returns one when a local model is
// unavailable, with the cause only in streamed text) formerly completed the turn, so a provider
// failure looked like finished work, its open tool completed, and a candidate was promoted. A
// refusal now fails the turn over a healthy, reusable child, keeps the streamed text, carries no
// raw stderr tail, finishes the open tool failed, and promotes nothing.
test('only unfinished async tools become background tasks, a refusal promotes none, and late completion needs no turn', async () => {
  const start_agent_turn = vi.fn(async () => null);
  const peer = scripted(
    {
      background_task_description: (update) =>
        update.sessionUpdate === 'tool_call' ? update.title : null,
    },
    ordinary,
    { start_agent_turn },
  );
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  await peer.prompt();
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'short',
    title: 'Short async command',
    status: 'in_progress',
  });
  peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'short', status: 'completed' });
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'long',
    title: 'Long async command',
    status: 'in_progress',
  });
  peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
  await peer.ended;
  expect(peer.events.filter((event) => event instanceof BackgroundTaskStarted)).toEqual([
    new BackgroundTaskStarted({ task_id: 'long', task_description: 'Long async command' }),
  ]);
  expect(
    peer.events
      .filter((event) => event instanceof ToolCallFinished)
      .map((event) => event.tool_call_id),
  ).toEqual(['short', 'long']);
  expect(peer.events.some((event) => event instanceof BackgroundTaskEnded)).toBe(false);
  peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'long', status: 'completed' });
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof BackgroundTaskEnded)).toBe(true),
  );
  expect(peer.events.at(-1)).toEqual(
    new BackgroundTaskEnded({ task_id: 'long', task_status: 'completed' }),
  );
  expect(peer.tokens.at(-1)).toBe(null);
  expect(start_agent_turn).not.toHaveBeenCalled();
  expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(1);
  // Folded refusal case: a later prompt on this reusable child streams its provider error as text,
  // opens a tool, and returns `refusal`. A failed turn normally attaches the stderr tail; a refusal
  // must not, so override the null stub with a non-null tail to prove the suppression.
  vi.spyOn(AcpLauncher.prototype, 'standard_error_tail').mockReturnValue('raw provider stderr');
  await peer.prompt('refused', null, 2);
  peer.update({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'HTTP 404: model unavailable' },
  });
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'refused-tool',
    title: 'Edit after refusal',
    status: 'in_progress',
  });
  await tick();
  peer.reply('session/prompt', {
    result: { stopReason: 'refusal', usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9 } },
  });
  await vi.waitFor(() =>
    expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(2),
  );
  const refusal_turn = peer.events.filter((event) => event instanceof TurnEnded).at(-1)!;
  expect([
    refusal_turn.ending,
    refusal_turn.child_disposition,
    refusal_turn.standard_error_tail,
  ]).toEqual(['failed', 'reusable', null]);
  expect(refusal_turn.error_summary).toBe('Scripted refused to complete this turn.');
  // The streamed text survives, usage is kept, the open tool finishes failed, and no new background
  // task starts: the only one is still the `long` task from the first turn.
  expect(
    peer.events
      .filter((event) => event instanceof AgentMessageCompleted)
      .some((event) => JSON.stringify(event.content).includes('HTTP 404')),
  ).toBe(true);
  expect(peer.events.some((event) => event instanceof TokenUsageReported)).toBe(true);
  expect(
    peer.events
      .filter((event) => event instanceof ToolCallFinished)
      .filter((event) => event.tool_call_id === 'refused-tool')
      .map((event) => event.tool_call_status),
  ).toEqual(['failed']);
  expect(peer.events.filter((event) => event instanceof BackgroundTaskStarted)).toHaveLength(1);
  await peer.child.stop();
});

// Session updates have no turn ID. No new prompt can safely reuse an unanswered connection.
test('an unanswered Stop retires the wire before the next write', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const start_agent_turn = vi.fn(async () => null);
  const peer = scripted({}, ordinary, { start_agent_turn });
  try {
    await peer.child.start(peer.resolved, { vendor_session_cursor: null });
    await peer.prompt('first');
    peer.update({ sessionUpdate: 'tool_call', toolCallId: 'old', title: 'Old', status: 'pending' });
    // An open file permission must not keep the queue from holding when the agent never confirms.
    peer.ask('write', ['/work/file.txt']);
    await tick();
    const stop = peer.child.cancel_running_turn();
    // Stop answered the open ask, so a racing answer finds nothing to grant.
    await expect(peer.child.answer_permission_ask('write:1', 'allow')).rejects.toBeInstanceOf(
      PermissionAnswerWriteFailed,
    );
    await vi.advanceTimersByTimeAsync(15_001);
    expect(await stop).toBe('unconfirmed');
    // The open ask received exactly one response, and it was cancelled, so no file was written.
    expect(responses_to(peer, 'ask-write')).toHaveLength(1);
    expect(cancelled_reply(peer, 'ask-write')).toBe(true);
    await expect(peer.prompt('second', null, 2)).rejects.toBeInstanceOf(NeedsRebind);
    // Frames already read before close can reach the callbacks after retirement.
    const count = peer.events.length;
    await peer.callbacks.session_update!({
      sessionId: SESSION,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD' } },
    });
    await peer.callbacks.session_update!({
      sessionId: SESSION,
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'old', status: 'completed' },
    });
    const late = await peer.callbacks.request_permission!(
      { sessionId: SESSION, toolCall: { toolCallId: 'old' }, options: [] },
      'old',
    );
    expect(await late.answer).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(peer.events).toHaveLength(count);
    expect(peer.requests('session/prompt')).toHaveLength(1);
    expect(peer.events.filter((event) => event instanceof ToolCallFinished)).toMatchObject([
      { tool_call_id: 'old', tool_call_status: 'failed' },
    ]);
    expect(peer.tokens.some((token) => token?.turn_number === 2)).toBe(false);
    expect(start_agent_turn).not.toHaveBeenCalled();
  } finally {
    await peer.child.stop();
  }
});

// The response gate orders incoming frames, but cannot delay an outgoing prompt.
test('a delayed report releases one write and a failed report blocks further writes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const publication = Promise.withResolvers<void>();
  const failed = Promise.withResolvers<void>();
  const reporting = Promise.withResolvers<void>();
  const peer = scripted({}, ordinary, {
    publication: vi
      .fn()
      .mockReturnValueOnce(publication.promise)
      .mockImplementationOnce(() => {
        reporting.resolve();
        return failed.promise;
      }),
  });
  try {
    await peer.child.start(peer.resolved, { vendor_session_cursor: null });
    await peer.prompt();
    // An open permission must not block a confirmed Stop. Answering it cancelled lets the agent confirm.
    peer.ask('write', ['/work/file.txt']);
    await tick();
    const stop = peer.child.cancel_running_turn();
    await vi.advanceTimersByTimeAsync(14999);
    peer.reply('session/prompt', { result: { stopReason: 'cancelled' } });
    await peer.ended;
    expect(responses_to(peer, 'ask-write')).toHaveLength(1);
    expect(cancelled_reply(peer, 'ask-write')).toBe(true);
    await vi.advanceTimersByTimeAsync(2);
    const result = await stop;
    if (typeof result !== 'object') throw new Error('Expected pending publication');
    const next = peer.prompt('next', null, 2);
    await tick();
    expect(peer.requests('session/prompt')).toHaveLength(1);
    publication.resolve();
    expect(await result.completion).toBe('published');
    await next;
    expect(peer.requests('session/prompt')).toHaveLength(2);
    expect(peer.requests('session/cancel')).toHaveLength(1);
    expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(1);

    // A pending ask_question must finish before the second report, even if publication fails.
    peer.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'ask',
      title: 'Run ask_question',
      kind: 'other',
      status: 'in_progress',
    });
    peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'ask', status: 'pending' });
    peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
    await reporting.promise;
    expect(peer.events.at(-1)).toBeInstanceOf(TurnEnded);
    const finished = peer.events.findIndex((event) => event instanceof ToolCallFinished);
    expect(peer.events[finished]).toMatchObject({
      tool_call_id: 'ask',
      tool_call_status: 'completed',
    });
    expect(finished).toBe(peer.events.length - 2);
    const secondStop = peer.child.cancel_running_turn();
    failed.reject(new Error('report failed'));
    expect(await secondStop).toBe('publication_failed');
    await expect(peer.prompt('third', null, 3)).rejects.toThrow('previous turn report failed');
    expect(peer.requests('session/cancel')).toHaveLength(1);
    expect(peer.requests('session/prompt')).toHaveLength(2);
  } finally {
    publication.resolve();
    failed.resolve();
    await peer.child.stop();
  }
});

// An agent that cannot read an attachment answers without it, and the prompt still counts as
// delivered. A flavor's `ignores_file_links` covers files, and the agent's own `image: false` covers
// images. Each refuses the whole prompt first and leaves the other attachment kind alone.
const a_file = () =>
  new MessageFile({
    stored_file_id: 'f1',
    media_type: 'text/plain',
    file_name: 'notes.md',
    byte_count: 1,
  });
const an_image = () =>
  new MessageImage({ stored_file_id: 'i1', media_type: 'image/png', file_name: 'secret.png' });
const IMAGE_BYTES = new Uint8Array([0, 255, 97]);
const words = (text: string) => new MessageText({ text });
/** A child whose agent sent exactly this `agentCapabilities`, or none. */
async function with_capabilities(agentCapabilities?: unknown, hooks: Partial<AcpFlavor> = {}) {
  const read = vi.fn(async () => IMAGE_BYTES);
  const path_of = vi.fn(() => '/scripted/notes.md');
  const peer = scripted(
    hooks,
    (method) =>
      method === 'initialize'
        ? {
            result: {
              protocolVersion: 1,
              ...(agentCapabilities === undefined ? {} : { agentCapabilities }),
            },
          }
        : ordinary(method),
    { message_files: { read, path_of } as unknown as ConversationMessageFiles },
  );
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  const write = (content: MessagePiece[]) =>
    peer.child.write_prompt({ conversation_id: 'scripted', turn_number: 1 }, content, {
      sender_label: 'Owner',
      sender_content: content,
      mode: PromptDeliveryMode.queue,
      selection_change: { model: 'other', reasoning_effort: null },
    });
  return {
    peer,
    async refuses(content: MessagePiece[]) {
      const writes = peer.writes.length;
      const refused = await write(content).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(PromptAttachmentUnsupported);
      expect((refused as Error).message).toBe(
        'This agent cannot read one or more attachments. Remove the unsupported image or file, then send the message again.',
      );
      // No selection change, prompt or other frame, and no attachment touched.
      expect(peer.writes).toHaveLength(writes);
      expect(read).not.toHaveBeenCalled();
      expect(path_of).not.toHaveBeenCalled();
    },
    /** The one prompt that reached the agent, block by block. */
    async sends(content: MessagePiece[]) {
      await write(content);
      const prompts = peer.requests('session/prompt');
      expect(prompts).toHaveLength(1);
      const blocks = (prompts[0] as unknown as { params: { prompt: ContentBlock[] } }).params
        .prompt;
      peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
      await peer.ended;
      return blocks;
    },
  };
}
const TEXT_BLOCK = { type: 'text', text: 'Owner:\nread these' };
const FILE_BLOCK = expect.objectContaining({
  type: 'resource_link',
  uri: 'file:///scripted/notes.md',
  name: 'notes.md',
});
const IMAGE_BLOCK = { type: 'image', data: 'AP9h', mimeType: 'image/png' };

test('an agent refuses only the attachments it cannot read, before the wire, and gets the rest', async () => {
  const claims = (image: unknown) => ({ promptCapabilities: { image, embeddedContext: true } });

  const no_images = await with_capabilities(claims(false));
  await no_images.refuses([an_image()]);
  await no_images.refuses([words('read these'), a_file(), an_image()]);
  // The corrected message goes once. Its file link still goes.
  expect(await no_images.sends([words('read these'), a_file()])).toEqual([TEXT_BLOCK, FILE_BLOCK]);
  await no_images.peer.child.stop();

  const no_files = await with_capabilities(claims(true), { ignores_file_links: true });
  await no_files.refuses([a_file()]);
  await no_files.refuses([words('read these'), an_image(), a_file()]);
  expect(await no_files.sends([words('read these'), an_image()])).toEqual([
    TEXT_BLOCK,
    IMAGE_BLOCK,
  ]);
  await no_files.peer.child.stop();

  // Only the agent's own `false` refuses. A missing or malformed claim sends, and so does a new
  // child whose agent says true after an earlier child said false.
  for (const capabilities of [
    claims(true),
    undefined,
    null,
    'none',
    {},
    { promptCapabilities: null },
    { promptCapabilities: {} },
    claims(null),
    claims('false'),
    claims(0),
  ]) {
    const open = await with_capabilities(capabilities);
    expect(await open.sends([words('read these'), a_file(), an_image()])).toEqual([
      TEXT_BLOCK,
      FILE_BLOCK,
      IMAGE_BLOCK,
    ]);
    await open.peer.child.stop();
  }

  // An image claim cannot rescue a reply that fails validation.
  const invalid = scripted({}, (method) =>
    method === 'initialize'
      ? { result: { protocolVersion: 'one', agentCapabilities: claims(true) } }
      : ordinary(method),
  );
  await expect(
    invalid.child.start(invalid.resolved, { vendor_session_cursor: null }),
  ).rejects.toBeInstanceOf(BackendSpawnFailed);
  expect(invalid.requests('session/new')).toEqual([]);
});
