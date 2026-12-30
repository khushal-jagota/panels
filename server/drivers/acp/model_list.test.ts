import {
  RequestError,
  type SessionConfigOption,
  type SetSessionConfigOptionResponse,
} from '@agentclientprotocol/sdk/unstable';
import { expect, test } from 'vitest';
import { model_read_facts, type BackendSnapshot } from '../../conversation/snapshot/contracts.ts';
import {
  with_finished_models,
  with_known_models,
  with_previous_catalog,
} from '../../conversation/snapshot/logic/catalog.ts';
import { catalog_models } from '../../conversation/snapshot/probe.ts';
import { models_of_account } from '../../conversation/backend_state.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import { catalog as copilot } from '../copilot/runtime.ts';
import { catalog as opencode } from '../opencode/catalog.ts';
import { read_model_list, type ModelListRecipe } from './model_list.ts';
import { is_login_refusal, is_sign_in_error } from './sign_in_error.ts';

const options = (model: string, models: string[], levels: string[]): SessionConfigOption[] => [
  {
    id: 'choice',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: models.map((value) => ({ value, name: value.toUpperCase() })),
  },
  {
    id: 'effort',
    name: 'Effort',
    category: 'thought_level',
    type: 'select',
    currentValue: levels[0]!,
    options: levels.map((value) => ({ value, name: value })),
  },
];
type Reply = string[] | Error | 'hangs' | { about: string };
async function read(recipe: Partial<ModelListRecipe>, replies: Record<string, Reply>) {
  const models = ['now', ...Object.keys(replies)];
  const stop = new AbortController();
  const result = await read_model_list(
    options('now', models, ['low']),
    { no_models: 'none', ...recipe },
    {
      stop: stop.signal,
      deadline_ms: performance.now() + 60_000,
      report: () => {},
      choose: async (_id, value, signal): Promise<SetSessionConfigOptionResponse> => {
        const reply = replies[value]!;
        if (reply instanceof Error) throw reply;
        if (Array.isArray(reply)) return { configOptions: options(value, models, reply) };
        if (typeof reply === 'object')
          return { configOptions: options(reply.about, models, ['other']) };
        // The read ends here, as it does when its time is over.
        stop.abort(new DOMException('over', 'TimeoutError'));
        signal.throwIfAborted();
        throw new Error('unreachable');
      },
    },
  );
  return {
    result,
    levels: Object.fromEntries(result.models.map((m) => [m.model_id, m.reasoning_effort_options])),
  };
}
const SECRET = 'CODE-1234 /private/path';

// Risk: one refused or silent model empties the list, a wrong reply gives a model the levels of
// another, or a missing level and a refusal look the same to the login check.
async function failures_keep_the_other_models() {
  const silent = await read(opencode, { good: ['high'], wrong: { about: 'good' }, stuck: 'hangs' });
  expect(silent.levels).toEqual({ now: ['low'], good: ['high'], wrong: null, stuck: null });
  expect(silent.result).toMatchObject({
    default_model_id: 'now',
    complete: false,
    model_read: 'levels_missing',
    diagnoses: [],
  });

  // An agent that ends, or sends an unreadable reply, does not confirm a login.
  const ended = await read(opencode, { broken: new Error(SECRET), good: ['high'] });
  expect(ended.levels).toEqual({ now: ['low'], broken: null, good: ['high'] });
  expect(ended.result.model_read).toBe('model_refused');

  const refused = await read(opencode, {
    invalid: new RequestError(-32602, SECRET),
    unsure: new RequestError(-32000, SECRET),
    good: ['high'],
  });
  // -32000 does not say that the choice is invalid, so the name stays.
  expect(refused.levels).toEqual({ now: ['low'], unsure: null, good: ['high'] });
  expect(refused.result.model_read).toBe('model_refused');
  expect(refused.result.diagnoses).toEqual([
    'OpenCode could not read every model. Check your provider setup with `opencode models`.',
  ]);
  expect(JSON.stringify(refused.result)).not.toMatch(/invalid|CODE|private/);

  // Copilot says this for a local provider that works, so it is no failure.
  const auto = await read(copilot, { auto: new RequestError(-32603, 'Auto is unavailable') });
  expect(auto.levels).toEqual({ now: ['low'] });
  expect(auto.result).toMatchObject({ complete: true, diagnoses: [] });
  expect((await read(copilot, { auto: new RequestError(-32603, SECRET) })).result).toMatchObject({
    model_read: 'model_refused',
    models: [{ model_id: 'now' }, { model_id: 'auto' }],
  });

  const choice = await read({ offer_default: () => false }, {});
  expect(choice.result).toMatchObject({ default_model_id: null, models: [{ model_id: 'now' }] });
  for (const reason of ['503 Service Unavailable', '429 Too Many Requests', 'connection lost']) {
    expect(is_login_refusal(new RequestError(-32000, reason))).toBe(false);
    expect(is_login_refusal(new RequestError(-32000, '401 Unauthorized: ' + reason))).toBe(true);
  }
  // An agent without the per-model check gets no extra request.
  expect((await read({}, { other: 'hangs' })).levels).toEqual({ now: ['low'], other: null });
  expect(is_sign_in_error(new RequestError(-32000, 'Authentication required'))).toBe(true);
  expect(is_sign_in_error(new RequestError(-32000, 'Session abc not found'))).toBe(false);
  const token = 'Authentication required: session token not found';
  expect(is_sign_in_error(new RequestError(-32000, token))).toBe(true);
}

// Risk: a later read brings back a choice that the agent called invalid, or gives a model levels
// from another model, program or login.
async function facts_stay_with_their_agent_and_login() {
  const card = async (replies: Record<string, Reply>, more: Partial<BackendSnapshot> = {}) =>
    ({
      backend_key: 'opencode',
      installed: true,
      executable_path: '/synthetic/opencode',
      version: '1',
      identity: null,
      update_advisory: null,
      ...((answer) => ({ ...catalog_models(answer), diagnoses: answer.diagnoses }))(
        (await read(opencode, replies)).result,
      ),
      ...more,
    }) as BackendSnapshot;
  const ids = (snapshot: BackendSnapshot) => snapshot.available_models.map((m) => m.model_id);
  const levels = (snapshot: BackendSnapshot) =>
    snapshot.available_models.map((m) => m.reasoning_effort_options);
  const before = await card({ a: ['high'], bad: new RequestError(-32602, SECRET) });
  const silent = { a: 'hangs', bad: 'hangs' } as const;

  const kept = with_known_models(await card(silent), before);
  expect([ids(kept), levels(kept)]).toEqual([
    ['now', 'a'],
    [['low'], ['high']],
  ]);
  expect(kept).toMatchObject({ model_read: 'model_refused', diagnoses: before.diagnoses });
  expect(kept[model_read_facts]!.hidden).toEqual(new Set(['bad']));
  const accepted = await card({ bad: ['medium'], a: 'hangs' });
  expect(ids(with_known_models(accepted, before))).toEqual(['now', 'bad', 'a']);
  const account = (label: string) => ({
    identity: {
      status: 'authenticated' as const,
      account_label: label,
      detail: null,
      login_command: null,
    },
  });
  for (const [now, then] of [
    [{ version: '2' }, {}],
    [{ executable_path: '/other' }, {}],
    [account('new'), account('old')],
  ] as Partial<BackendSnapshot>[][])
    expect(
      levels(with_known_models(await card(silent, now), { ...before, ...then })),
      JSON.stringify(now),
    ).toEqual([['low'], null, null]);

  // The names came first, and the rest refused a choice that they had shown.
  const names = { ...(await card(silent)), model_read: 'pending' as const };
  const rest = (await read(opencode, { a: ['high'], bad: new RequestError(-32602, SECRET) }))
    .result;
  const finished = with_finished_models(names, catalog_models(rest), rest.diagnoses);
  expect(ids(finished)).toEqual(['now', 'a']);
  expect(JSON.stringify(finished)).not.toMatch(/bad|CODE|private/);

  // Another machine of the same account does not bring it back, also while the levels load.
  const current_key = {
    machine_id: 'm',
    backend_key: finished.backend_key,
    account_id: finished.backend_key,
  };
  const others = {
    all: () => [
      {
        snapshot_json: JSON.stringify({
          ...before,
          ...account('a'),
          available_models: accepted.available_models,
        }),
      },
    ],
  } as unknown as ReadSql;
  for (const model_read of ['pending', 'model_refused'] as const)
    expect(
      models_of_account(others, current_key, { ...finished, ...account('a'), model_read }),
    ).toBe(finished.available_models);
  const clean = { ...finished, ...account('a'), model_read: undefined };
  expect(models_of_account(others, current_key, clean).map((m) => m.model_id)).toEqual([
    'now',
    'a',
    'bad',
  ]);

  // An empty read falls back to that list, and a sign-out does not.
  const empty = { ...before, available_models: [], models_complete: false, model_read: undefined };
  expect(ids(with_previous_catalog(empty, finished))).toEqual(['now', 'a']);
  const signed_out = { ...account('new').identity, status: 'unauthenticated' as const };
  expect(ids(with_previous_catalog({ ...empty, identity: signed_out }, finished))).toEqual([]);
  expect(with_previous_catalog(empty, names).model_read).toBe('levels_missing');
}

test('a model list keeps what each model proved, and nothing else', async () => {
  await failures_keep_the_other_models();
  await facts_stay_with_their_agent_and_login();
});
