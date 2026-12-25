import { expect, test } from 'vitest';
import { codex_account_limit } from './account_limit.ts';

// Risk: a spend limit reads as an allowance that comes back, or Codex's local time reads as UTC.
test('the sentence of Codex gives the scope and the reset time of a limit', () => {
  const now = new Date(2026, 10, 22, 11, 0);
  const read = (message: string, codexErrorInfo = 'usageLimitExceeded') =>
    codex_account_limit({ message, codexErrorInfo, additionalDetails: null }, now);
  const every = (resets_at: Date | null) => ({
    resets_at: resets_at?.toISOString() ?? null,
    this_model_only: false,
  });
  const reached = 'You’ve hit your usage limit. Visit https://example.test/usage to buy more or';
  expect(read(`${reached} try again at Nov 29th, 2026 5:00 PM.`)).toEqual(
    every(new Date(2026, 10, 29, 17, 0)),
  );
  expect(read(`${reached} try again at 12:10 PM.`)).toEqual(every(new Date(2026, 10, 22, 12, 10)));
  expect(read("You've hit your usage limit. Try again at Dec 1st, 2026 12:05 AM.")).toEqual(
    every(new Date(2026, 11, 1, 0, 5)),
  );
  expect(read(`Error running remote compact task: ${reached} try again later.`)).toEqual(
    every(null),
  );
  expect(
    read(
      'You’ve hit your usage limit for Sample-1.5. Switch to another model now, or try again at 2:26 PM.',
    ),
  ).toEqual({ ...every(new Date(2026, 10, 22, 14, 26)), this_model_only: true });
  expect(read('Your workspace is out of credits. Add credits to continue.')).toBeNull();
  expect(read(`${reached} try again later.`, 'rateLimitExceeded')).toBeNull();
});
