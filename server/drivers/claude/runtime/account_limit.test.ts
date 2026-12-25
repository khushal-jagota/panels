import { expect, test } from 'vitest';
import { claude_account_limit } from './account_limit.ts';

// Risk: the clear sentence says that an allowance comes back when a person must raise a spend
// limit, when paid usage goes on, or when the scope of the limit is unknown.
test('only a used-up allowance with a known scope is an account limit', () => {
  const now = new Date('2026-12-25T12:00:00Z');
  const resetsAt = Date.parse('2026-12-26T14:00:00Z') / 1000;
  // The shape that Claude Code 2.1.354 saves with its weekly limit error.
  const weekly = {
    status: 'rejected',
    resetsAt,
    rateLimitType: 'seven_day',
    overageStatus: 'rejected',
    overageDisabledReason: 'org_level_disabled',
    isUsingOverage: false,
  };
  const read = (change: Record<string, unknown>) =>
    claude_account_limit({ ...weekly, ...change }, now);
  const resets_at = '2026-12-26T14:00:00.000Z';
  expect(read({})).toEqual({ resets_at, this_model_only: false });
  expect(read({ resetsAt: undefined })).toEqual({ resets_at: null, this_model_only: false });
  expect(read({ rateLimitType: 'seven_day_opus' })).toEqual({ resets_at, this_model_only: true });
  for (const change of [
    { status: 'allowed_warning' },
    { overageDisabledReason: 'org_level_disabled_until' },
    { overageDisabledReason: 'out_of_credits' },
    { overageStatus: 'allowed' },
    { isUsingOverage: true },
    { rateLimitType: 'overage' },
    { rateLimitType: undefined },
    { resetsAt: now.getTime() / 1000 - 1 },
  ])
    expect(read(change), JSON.stringify(change)).toBeNull();
  // An API key gives the error without an event.
  expect(claude_account_limit(null, now)).toBeNull();
});
