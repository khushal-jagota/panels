import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { compareSignedPayload, compare_signed_programs } from './promote_mac.ts';

test('promotion allows only the build identity bytes in the runtime marker', async () => {
  const work = await mkdtemp(join(tmpdir(), 'mac-promotion-'));
  const before = join(work, 'before'),
    after = join(work, 'after');
  const original = '{"application_revision":"ab","build_id":"old"}\n';
  try {
    await mkdir(before);
    await writeFile(join(before, 'mac-runtime.json'), original);
    await writeFile(join(before, 'manifest.json'), '{"source_digest":"qualified"}');
    await cp(before, after, { recursive: true });
    await writeFile(join(after, 'mac-runtime.json'), original.replace('old', 'new'));
    await compareSignedPayload(before, after, 'old', 'new');
    await writeFile(join(after, 'mac-runtime.json'), original.replace('old', 'new').trimEnd());
    await expect(compareSignedPayload(before, after, 'old', 'new')).rejects.toThrow();
    await writeFile(join(after, 'mac-runtime.json'), original.replace('old', 'new'));
    await writeFile(join(after, 'manifest.json'), '{"source_digest":"different"}');
    await expect(compareSignedPayload(before, after, 'old', 'new')).rejects.toThrow(
      /manifest.json/,
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

/** A program with 80 free bytes in the last page of its __LINKEDIT, as the Messages helper has. */
function program(signature_bytes: number, memory_bytes: number) {
  const linkedit = 32,
    signature = linkedit + 72,
    segment_start = 0x4000,
    signature_start = segment_start + 0x3000;
  const bytes = Buffer.alloc(signature_start + signature_bytes, 7);
  bytes.fill(0, 0, signature + 16);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(0x100000c, 4);
  bytes.writeUInt32LE(2, 16);
  bytes.writeUInt32LE(72 + 16, 20);
  bytes.writeUInt32LE(0x19, linkedit);
  bytes.writeUInt32LE(72, linkedit + 4);
  bytes.write('__LINKEDIT', linkedit + 8);
  bytes.writeBigUInt64LE(BigInt(memory_bytes), linkedit + 32);
  bytes.writeBigUInt64LE(BigInt(segment_start), linkedit + 40);
  bytes.writeBigUInt64LE(BigInt(0x3000 + signature_bytes), linkedit + 48);
  bytes.writeUInt32LE(0x1d, signature);
  bytes.writeUInt32LE(16, signature + 4);
  bytes.writeUInt32LE(signature_start, signature + 8);
  bytes.writeUInt32LE(signature_bytes, signature + 12);
  return bytes;
}

test('a larger signature may add a page to a program and nothing else', () => {
  const original = program(0x4fb0, 0x8000);
  const compare = (signed: Buffer) => compare_signed_programs(original, signed, 'helper');
  compare(program(0x5070, 0xc000));
  expect(() => compare(program(0x5070, 0x8000))).toThrow();
  expect(() => compare(program(0x5070, 0x10000))).toThrow();
  // The flags of __LINKEDIT, the page before it, and its last byte before the signature.
  for (const at of [32 + 68, 0x3fff, 0x6fff]) {
    const changed = program(0x5070, 0xc000);
    changed[at]! ^= 1;
    expect(() => compare(changed)).toThrow('helper changed outside its signature');
  }
  expect(() => compare(Buffer.concat([program(0x5070, 0xc000), Buffer.alloc(1)]))).toThrow();
});
