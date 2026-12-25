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

/** The answer of a push whose outcome nobody knows. Git shows the words and says that it failed. */
export function cut_push(message: string): Buffer {
  return Buffer.concat([channel(2, Buffer.from(message + '\n')), END]);
}
/** Passes only whole packets on, so that `cut_push` still fits after a break. */
export async function* whole_packets(source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  let kept: Buffer = Buffer.alloc(0);
  for await (const chunk of source) {
    kept = Buffer.concat([kept, chunk]);
    let end = 0;
    while (end + 4 <= kept.length) {
      const length = Math.max(4, Number.parseInt(kept.toString('latin1', end, end + 4), 16) || 4);
      if (end + length > kept.length) break;
      end += length;
    }
    if (end) yield kept.subarray(0, end);
    kept = kept.subarray(end);
  }
  if (kept.length) yield kept;
}
