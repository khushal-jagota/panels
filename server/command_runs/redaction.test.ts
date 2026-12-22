// Risk: output arrives in chunks of any size, so a key can be split across two of them, and one
// key can contain or overlap another, such as a username inside its password. The real-process
// case in `machine.test.ts` cannot choose where a pipe splits its output.
import { expect, test } from 'vitest';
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

test('a key is replaced whole, however its chunks split and whatever other key it overlaps', () => {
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
    ['a key with a letter of the marker', { d: 'd' }, ['dd'], '[redacted:d]'],
  ];
  for (const [name, values, chunks, expected] of cases)
    expect(redacted(values, chunks), name).toBe(expected);
});
