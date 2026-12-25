/**
 * Risk: a sender's partial choice becomes the wrong whole choice, so a Worker runs on an effort
 * that nobody picked.
 */
import { expect, it } from 'vitest';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import { selection_change_from_wire, whole_pick } from './run_choice.ts';
import type { NamedChoice, RunChoice } from './run_choice.ts';

const claude = 'claude' as BackendInstanceId;
const codex = 'codex' as BackendInstanceId;
const RUNS: RunChoice = {
  backend_key: claude,
  account_id: 'acc_work',
  model: 'sample-large',
  reasoning_effort: 'high',
};

it.each<[string, NamedChoice, boolean, RunChoice | null]>([
  ['nothing named', {}, true, null],
  [
    'the same whole choice, as the iPhone sends with every message',
    { backend_key: claude, model: 'sample-large', reasoning_effort: 'high' },
    true,
    null,
  ],
  ['an effort only', { reasoning_effort: 'low' }, true, { ...RUNS, reasoning_effort: 'low' }],
  [
    'the model default, named as null',
    { reasoning_effort: null },
    true,
    { ...RUNS, reasoning_effort: null },
  ],
  [
    'a model only keeps the effort',
    { model: 'sample-medium' },
    true,
    { ...RUNS, model: 'sample-medium' },
  ],
  [
    'a whole pick from the web',
    { backend_key: claude, model: 'sample-medium', reasoning_effort: null },
    true,
    { ...RUNS, model: 'sample-medium', reasoning_effort: null },
  ],
  [
    'a new conversation on another backend takes its model default effort',
    { backend_key: codex, model: 'sample-live' },
    false,
    { backend_key: codex, account_id: null, model: 'sample-live', reasoning_effort: null },
  ],
])('%s', (_name, named, backend_fixed, pick) => {
  expect(whole_pick(named, RUNS, { backend_fixed })).toEqual(pick);
});

it('refuses another backend without its model, and another backend or account for a conversation', () => {
  expect(() => whole_pick({ backend_key: codex }, RUNS, { backend_fixed: false })).toThrow(
    'a choice of another backend has to name its model',
  );
  expect(() =>
    whole_pick({ backend_key: codex, model: 'sample-live' }, RUNS, { backend_fixed: true }),
  ).toThrow('a conversation keeps its backend');
  expect(() => whole_pick({ account_id: 'claude' }, RUNS, { backend_fixed: true })).toThrow(
    'a conversation keeps its account',
  );
  // A saved choice can go back to the default account.
  expect(whole_pick({ account_id: null }, RUNS, { backend_fixed: false })?.account_id).toBeNull();
});

it.each([
  [
    'this build writes a whole change',
    { model_change: 'sample-medium', reasoning_effort_change: null, reasoning_effort_is_set: true },
    { model: 'sample-medium', reasoning_effort: null },
  ],
  [
    'an older home sends an effort only',
    { model_change: null, reasoning_effort_change: 'low', reasoning_effort_is_set: false },
    { model: 'sample-large', reasoning_effort: 'low' },
  ],
  [
    'no change',
    { model_change: null, reasoning_effort_change: null, reasoning_effort_is_set: false },
    null,
  ],
])('reads the wire: %s', (_name, fields, change) => {
  expect(selection_change_from_wire(fields, RUNS)).toEqual(change);
});
