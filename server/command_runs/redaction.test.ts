// Risk: output arrives in chunks of any size, so a key can be split across two of them, and one
// key can contain or overlap another, such as a username inside its password. The real-process
// case in `machine.test.ts` cannot choose where a pipe splits its output.
import { expect, test } from 'vitest';
import { MAX_COMMAND_OUTPUT_BYTES } from './contracts.ts';
import { carried_output } from './machine.ts';
import { RedactedStream, RunSecrets } from './redaction.ts';

function redacted(values: Record<string, string>, chunks: string[]): string {
  const secrets = new RunSecrets();
  for (const [name, value] of Object.entries(values)) secrets.add(name, value);
  const written: Buffer[] = [];
  const stream = new RedactedStream(secrets, (chunk) => written.push(Buffer.from(chunk)));
  for (const chunk of chunks) stream.write(Buffer.from(chunk));
  stream.end();
  stream.write(Buffer.from('after the end'));
  return Buffer.concat(written).toString();
}

test('command output hides each key whole, however its chunks split, and keeps its first part when it is too large', () => {
  const cases: [string, Record<string, string>, string[], string][] = [
    [
      'split across chunks',
      { short: 'abc123', long: 'xx-abc123-yy' },
      ['one ab', 'c123 two x', 'x-abc1', '23-yy three ', 'end'],
      'one [redacted:short] two [redacted:long] three end',
    ],
    [
      'a whole shorter key inside a split longer one',
      { user: 'admin', password: 'admin-pass-123' },
      ['x admin-pa', 'ss-123 y'],
      'x [redacted:password] y',
    ],
    ['overlapping keys', { a: 'abcd', b: 'cdef' }, ['abcdef'], '[redacted:a]'],
    [
      'the start of a key when the output stops',
      { k: 'SECRETVALUE' },
      ['out SECRE'],
      'out [redacted:k]',
    ],
    [
      'a key without the newline that the shell removes',
      { k: 'multi\nline\n' },
      ['Bearer multi\nli', 'ne; ok'],
      'Bearer [redacted:k]; ok',
    ],
    ['a key with a letter of the marker', { d: 'd' }, ['dd'], '[redacted:d][redacted:d]'],
    ['two keys side by side', { a: 'abcd', b: 'efgh' }, ['abcdefgh'], '[redacted:a][redacted:b]'],
  ];
  for (const [name, values, chunks, expected] of cases) {
    expect(redacted(values, chunks), name).toBe(expected);
    const output = chunks.join('');
    for (let cut = 0; cut <= output.length; cut++)
      expect(
        redacted(values, [output.slice(0, cut), output.slice(cut)]),
        `${name}, cut at ${cut}`,
      ).toBe(expected);
  }

  // Risk: an output too large to carry reaches the home empty, or over the result's limit, so its
  // stage cannot file the first part. JSON escapes make text longer than its bytes, and a cut can
  // fall inside a character that takes two code units.
  expect(carried_output('All checks pass.\n'), 'output that fits').toEqual({
    text: 'All checks pass.\n',
    cut: false,
  });
  const quotes = carried_output('"'.repeat(MAX_COMMAND_OUTPUT_BYTES));
  expect(quotes.cut, 'quotes').toBe(true);
  expect(quotes.text.length, 'quotes').toBeGreaterThan(MAX_COMMAND_OUTPUT_BYTES / 4);
  expect(Buffer.byteLength(JSON.stringify(quotes.text)), 'quotes').toBeLessThanOrEqual(
    MAX_COMMAND_OUTPUT_BYTES,
  );
  const emoji = carried_output('😀'.repeat(MAX_COMMAND_OUTPUT_BYTES));
  expect(emoji.cut, 'emoji').toBe(true);
  expect(emoji.text, 'emoji').toBe('😀'.repeat(emoji.text.length / 2));
});
