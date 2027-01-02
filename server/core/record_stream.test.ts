import { PassThrough, Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { read_records } from './record_stream.ts';

test('physical records survive arbitrary byte boundaries and a final partial line', async () => {
  const value = '☃\u2028😀\u2029\\u2028\\u2029';
  const encoded = JSON.stringify({ value });
  const large = 'x'.repeat(2 ** 21);
  const bytes = Buffer.from(encoded + '\r\n');
  const records = read_records(
    Readable.from([
      ...Array.from(bytes, (byte) => Buffer.from([byte])),
      Buffer.from('\ninvalid\rrecord\n' + encoded + '\n' + large),
    ]),
  );
  const lines = await records.toArray();
  expect(lines).toEqual([encoded, '', 'invalid\rrecord', encoded, large]);
  expect(JSON.parse(lines[0])).toEqual({ value });
});

test('early exit leaves a duplex open for its reply and input errors reject the reader', async () => {
  const socket = new PassThrough();
  const records = read_records(socket);
  socket.write('one\ntwo\n');
  for await (const line of records) {
    expect(line).toBe('one');
    break;
  }
  expect(socket.write('reply')).toBe(true);
  socket.destroy();

  const stopped = new PassThrough();
  const interrupted = read_records(stopped).toArray();
  stopped.write('partial');
  stopped.destroy();
  await expect(interrupted).rejects.toThrow();

  const broken = new PassThrough();
  const reading = read_records(broken).toArray();
  broken.destroy(new Error('interrupted'));
  await expect(reading).rejects.toThrow('interrupted');
});
