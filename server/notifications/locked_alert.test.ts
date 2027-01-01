import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { LOCKED_ALERT_SIZES, lock_alert } from './logic/locked_alert.ts';
import { open_alert } from './testing/open_alert.ts';

const shared = JSON.parse(
  readFileSync(
    new URL('../../ios/RegularStaffTests/Fixtures/locked-alerts.json', import.meta.url),
    'utf8',
  ),
) as {
  message_key: string;
  examples: { name: string; open: unknown; sealed: string }[];
};

test('the home locks alerts in the form of the examples that the iPhone app opens', () => {
  expect(shared.examples.map(({ sealed }) => open_alert(shared.message_key, sealed).bytes)).toEqual(
    [...LOCKED_ALERT_SIZES],
  );
  for (const { open, sealed } of shared.examples) {
    expect(JSON.parse(open_alert(shared.message_key, sealed).text)).toEqual(open);
    const again = lock_alert(shared.message_key, Buffer.from(JSON.stringify(open)));
    expect(again).toHaveLength(sealed.length);
    expect(again).not.toBe(sealed);
    expect(JSON.parse(open_alert(shared.message_key, again).text)).toEqual(open);
  }
  const changed = Buffer.from(shared.examples[0]!.sealed, 'base64');
  changed[20]! ^= 1;
  expect(() => open_alert(shared.message_key, changed.toString('base64'))).toThrow();
});
