import { bothNames } from '../shared/renamedHeaders.ts';
import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';
import { addAbortListener } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { file_version } from '../core/http/static.ts';
import type { OwnedOneShotChildren } from '../lifecycle/contracts.ts';
import { child_lifetime, signal_child } from '../lifecycle/owned_processes.ts';

const PREVIEW_HEADER = 'x-regular-staff-chat-preview';
const MAX_ENTRIES = 64;
const MAX_JOBS = 16;
const PARALLEL_JOBS = 2;
const MAX_OUTPUT = 512 * 1024;
const FORMATS = new Map([
  ['image/avif', 'mov'],
  ['image/bmp', 'bmp_pipe'],
  ['image/jpeg', 'jpeg_pipe'],
  ['image/png', 'png_pipe'],
  ['image/webp', 'webp_pipe'],
  ['video/mp4', 'mov'],
  ['video/quicktime', 'mov'],
  ['video/webm', 'matroska'],
  ['video/ogg', 'ogg'],
  ['video/x-m4v', 'mov'],
]);
type Preview = { body: Buffer; type: string; tag: string; duration: string | undefined };
type Entry = {
  version: string;
  preview: Promise<Preview | null>;
  readers: number;
  abandoned: AbortController;
};

export async function preview_missing(reply: FastifyReply): Promise<void> {
  await reply
    .headers(bothNames({ [PREVIEW_HEADER]: 'missing' }))
    .header('cache-control', 'no-store')
    .code(404)
    .send();
}

// Only still pictures can replace an original in a design. A PNG animation announces
// itself before the first image data. Extended WebP puts its animation flag in VP8X.
async function still_picture(input: FileHandle, mime: string): Promise<boolean> {
  // If the metadata alone exceeds the read limit, keep the original.
  const header = Buffer.alloc(mime === 'image/png' ? 64 * 1024 : 21);
  const { bytesRead } = await input.read(header, 0, header.length, 0);
  if (mime === 'image/webp')
    return bytesRead === 21 && (header.toString('ascii', 12, 16) !== 'VP8X' || !(header[20]! & 2));
  for (let at = 8; at + 8 <= bytesRead; at += 12 + header.readUInt32BE(at)) {
    const chunk = header.toString('ascii', at + 4, at + 8);
    if (chunk === 'acTL') return false;
    if (chunk === 'IDAT') return true;
  }
  return false;
}

/** The cache is shared, so the caller must authorize the original on every read. */
export class ChatPreviews {
  private readonly cache = new Map<string, Entry>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;

  private readonly children: OwnedOneShotChildren;

  constructor(children: OwnedOneShotChildren) {
    this.children = children;
  }

  missing(key: string, reply: FastifyReply): Promise<void> {
    this.cache.delete(key);
    return preview_missing(reply);
  }

  async send(
    request: FastifyRequest,
    reply: FastifyReply,
    key: string,
    path: string,
    mime: string,
  ): Promise<void> {
    const card =
      (mime === 'image/png' || mime === 'image/webp') &&
      (request.query as { card?: string }).card === '1';
    if (card) key = 'card/' + key;
    const format = FORMATS.get(mime);
    if (!format) {
      this.cache.delete(key);
      await reply.header('cache-control', 'no-store').code(415).send();
      return;
    }

    const original = await this.source(path);
    if (reply.raw.destroyed) return;
    if (!original) return this.missing(key, reply);
    const current = file_version(original);
    let entry = this.cache.get(key);
    this.cache.delete(key);
    if (entry?.version !== current) {
      if (this.running + this.waiting.length >= MAX_JOBS) {
        await reply.header('cache-control', 'no-store').code(503).send();
        return;
      }
      const abandoned = new AbortController();
      const preview = this.generate(path, current, mime, format, abandoned.signal, card);
      entry = { version: current, preview, readers: 0, abandoned };
    }
    this.cache.set(key, entry);
    if (this.cache.size > MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!);

    const job = entry;
    job.readers++;
    const left = () => {
      if (--job.readers > 0) return;
      if (this.cache.get(key) === job) this.cache.delete(key);
      job.abandoned.abort();
    };
    reply.raw.once('close', left);
    const media = await entry.preview;
    reply.raw.off('close', left);
    const latest = await this.source(path);
    if (!latest || file_version(latest) !== current) {
      if (this.cache.get(key) === entry) this.cache.delete(key);
      return preview_missing(reply);
    }
    if (!media) {
      await reply.header('cache-control', 'no-store').code(415).send();
      return;
    }
    reply
      .header('cache-control', 'private, no-cache')
      .headers(bothNames({ [PREVIEW_HEADER]: 'ready' }))
      .header('x-content-type-options', 'nosniff')
      .header('etag', media.tag);
    if (media.duration)
      reply.headers(bothNames({ 'x-regular-staff-video-duration': media.duration }));
    const validators = request.headers['if-none-match']?.split(',');
    if (validators?.some((tag) => ['*', media.tag].includes(tag.trim().replace(/^W\//, '')))) {
      await reply.code(304).send();
      return;
    }
    reply.type(media.type).header('content-length', media.body.length);
    await reply.send(request.method === 'HEAD' ? Buffer.alloc(0) : media.body);
  }

  private async source(path: string): Promise<BigIntStats | null> {
    const info = await stat(path, { bigint: true }).catch(() => null);
    return info?.isFile() ? info : null;
  }

  private async generate(
    path: string,
    current: string,
    mime: string,
    format: string,
    abandoned: AbortSignal,
    card: boolean,
  ): Promise<Preview | null> {
    if (this.running < PARALLEL_JOBS) this.running++;
    else if (!(await this.turn(abandoned))) return null;
    try {
      if (this.children.signal.aborted || abandoned.aborted) return null;
      const input = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const info = await input.stat({ bigint: true });
        if (abandoned.aborted || !info.isFile() || file_version(info) !== current) return null;
        if (card && !(await still_picture(input, mime))) return null;
        return await this.render(input, mime, format, abandoned, card);
      } finally {
        await input.close();
      }
    } catch {
      return null;
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  private turn(abandoned: AbortSignal): Promise<boolean> {
    return new Promise((done) => {
      const ready = () => done(true);
      this.waiting.push(ready);
      abandoned.addEventListener('abort', () => {
        const place = this.waiting.indexOf(ready);
        if (place < 0) return;
        this.waiting.splice(place, 1);
        done(false);
      });
    });
  }

  private async render(
    input: FileHandle,
    mime: string,
    format: string,
    abandoned: AbortSignal,
    card: boolean,
  ): Promise<Preview | null> {
    // Inherit only the authorized file descriptor, so the demuxer can only read that local file.
    const inputPath = process.platform === 'linux' ? '/proc/self/fd/3' : '/dev/fd/3';
    const png = card || mime === 'image/png';
    const child = this.children.spawn(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'info',
        '-max_alloc',
        '67108864',
        '-threads',
        '1',
        '-filter_threads',
        '1',
        '-protocol_whitelist',
        'file',
        '-format_whitelist',
        format,
        '-i',
        inputPath,
        '-map',
        '0:v:0',
        '-frames:v',
        '1',
        '-vf',
        // Match two pixels per point at the standard card heights (pictureSize.ts).
        card
          ? "scale=w='min(640,iw)':h='min(if(lt(iw,ih),480,320),ih)':force_original_aspect_ratio=decrease:flags=lanczos"
          : "scale=w='min(640,iw)':h='min(640,ih)':force_original_aspect_ratio=decrease",
        '-threads',
        '1',
        '-c:v',
        png ? 'png' : 'mjpeg',
        ...(card ? ['-pix_fmt', 'rgba', '-pred', 'sub'] : []),
        '-q:v',
        '5',
        '-f',
        'image2pipe',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe', input.fd] },
    );
    const chunks: Buffer[] = [];
    let length = 0;
    let diagnostic = '';
    let failed = false;
    const stop = () => {
      failed = true;
      signal_child(child, 'SIGKILL');
    };
    const timeout = addAbortListener(AbortSignal.any([AbortSignal.timeout(6000), abandoned]), stop);
    child.stdout!.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length > MAX_OUTPUT) stop();
      else chunks.push(chunk);
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      if (diagnostic.length < 8192) diagnostic += chunk.toString();
    });
    child.stdout!.on('error', stop);
    child.stderr!.on('error', stop);
    try {
      await child_lifetime(child).closed;
    } finally {
      timeout[Symbol.dispose]();
    }
    if (failed || child.exitCode !== 0 || !length) return null;
    const body = Buffer.concat(chunks, length);
    const tag = '"' + createHash('sha256').update(body).digest('hex') + '"';
    const time = mime.startsWith('video/')
      ? /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(diagnostic)
      : null;
    const duration = time
      ? String(Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]))
      : undefined;
    return { body, type: png ? 'image/png' : 'image/jpeg', tag, duration };
  }
}
