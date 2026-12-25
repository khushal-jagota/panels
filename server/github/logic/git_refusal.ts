import type { RefUpdate } from './request.ts';

function packet(content: Buffer | string): Buffer {
  const bytes = Buffer.from(content as string);
  return Buffer.concat([Buffer.from((bytes.length + 4).toString(16).padStart(4, '0')), bytes]);
}
const END = Buffer.from('0000');
const channel = (number: number, content: Buffer): Buffer =>
  packet(Buffer.concat([Buffer.from([number]), content]));

/** The answer that makes `git push` show the reason, and not only an HTTP number. */
export function refused_push(updates: readonly RefUpdate[], message: string): Buffer {
  const report = Buffer.concat([
    packet('unpack ok\n'),
    ...updates.map(({ ref }) => packet(`ng ${ref} stopped by Regular Staff\n`)),
    END,
  ]);
  return Buffer.concat([channel(2, Buffer.from(message + '\n')), channel(1, report), END]);
}
