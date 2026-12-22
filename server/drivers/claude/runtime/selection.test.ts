/** Claude's selection rule, the only proof of it now that the adapter no longer throws. */
import { expect, it } from 'vitest';
import type { BackendSelection } from '../../core/selection.ts';
import { claude_selection_transition } from '../models.ts';

const session_capabilities = {
  sessions: { supportsModelSwitchInSession: false },
  turns: { supportsActiveSteering: true, wakesOnBackgroundCompletion: true },
};
const current: BackendSelection = { model: 'sample-small', reasoning_effort: 'low' };
const changes: [string, BackendSelection, BackendSelection, string][] = [
  [
    'a model change',
    current,
    { model: 'sample-large', reasoning_effort: 'low' },
    'restart_session',
  ],
  [
    'an effort change to a live level',
    current,
    { model: 'sample-small', reasoning_effort: 'high' },
    'apply_on_next_turn',
  ],
  [
    'an effort change to null',
    current,
    { model: 'sample-small', reasoning_effort: null },
    'restart_session',
  ],
  [
    'an effort change to a non-live level',
    current,
    { model: 'sample-small', reasoning_effort: 'minimal' },
    'restart_session',
  ],
  [
    'no change',
    { model: 'sample-small', reasoning_effort: null },
    { model: 'sample-small', reasoning_effort: null },
    'apply_on_next_turn',
  ],
];
it('restarts for a model or an effort Claude cannot change live, else applies on the next turn', () => {
  expect(
    changes.map(([change, from, target]) => [
      change,
      claude_selection_transition({ current: from, target, session_capabilities }),
    ]),
  ).toEqual(changes.map(([change, , , type]) => [change, { type }]));
});
