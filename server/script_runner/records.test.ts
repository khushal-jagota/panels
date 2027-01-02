import { expect, test } from 'vitest';
import { ScriptRunner } from './index.ts';

test('script setup and a helper response preserve Unicode and exact integers across the socket', async () => {
  const value = 'a\u2028b\u2029c\\u2028';
  const outcome = await new ScriptRunner(Promise.resolve(null)).run({
    id: 'unicode',
    text: 'export default async ({context, call}) => [context, (await call("echo", {context})).map(String)]',
    context: value,
    limits: { wall_seconds: 10, output_bytes: 4096, response_bytes: 4096, heap_megabytes: 128 },
    deadline_monotonic: performance.now() / 1000 + 10,
    helpers: new URL(
      'data:text/javascript,export default helpers => ({helpers, returned: value => value})',
    ),
    operations: { echo: ({ context }) => ({ value: [context, 9007199254740993n] }) },
    fault_codes: [],
    excerpt_characters: 100,
  });
  expect(outcome.fault).toBeNull();
  expect(outcome.value).toEqual([value, [value, '9007199254740993']]);
});
