/** The process that `media.ts` starts: a HEIC, HEIF or AVIF photo in, a PNG for the agent out. */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { png, points_of, smaller } from '../png.ts';

/** GBrain's own limits for a photo: `converters/guards/image-guard.ts`. */
const MOST_POINTS = 268_402_689;
const LONGEST_SIDE = 32_768;
/** An agent takes 5 MB for one picture. This many points stay below it, also when nothing packs. */
const SHOWN_POINTS = 1_200_000;

const [gbrain, path, target] = process.argv.slice(2) as [string, string, string];
// GBrain starts itself in this way to read such a photo: `image-decode-worker.ts`.
// The question and the answer are a length, a JSON text of that length, and then the bytes.
const question = Buffer.from(
  JSON.stringify({ ext: extname(path), maxPixels: MOST_POINTS, maxDimension: LONGEST_SIDE }),
);
const length = Buffer.alloc(4);
length.writeUInt32BE(question.length);
const { stdout, stderr, error } = spawnSync(gbrain, [], {
  env: { GBRAIN_INTERNAL_IMAGE_DECODE: '1' },
  input: Buffer.concat([length, question, readFileSync(path)]),
  maxBuffer: 1024 ** 3,
});
if (error) throw error;
if (stdout.length < 4) throw new Error('GBrain gave no picture: ' + stderr.toString());
const start = 4 + stdout.readUInt32BE(0);
const answer = JSON.parse(stdout.toString('utf8', 4, start)) as { ok: boolean; message?: string };
if (!answer.ok) throw new Error('GBrain could not read the photo: ' + answer.message);
writeFileSync(target, png(smaller(points_of(stdout.subarray(start)), SHOWN_POINTS)));
