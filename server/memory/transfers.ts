import { gunzipSync, gzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { PlannerError, type Principal } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';

// The machine relay has a one MiB limit, including its envelope.
const PART = 384 * 1024;
const MAX = 256 * 1024 * 1024;
export function* parts(files: Record<string, string>) {
  const packed = gzipSync(JSON.stringify(files)).toString('base64');
  const upload = randomUUID();
  for (let offset = 0; offset < packed.length; offset += PART) {
    yield {
      upload,
      offset,
      part: packed.slice(offset, offset + PART),
      last: offset + PART >= packed.length,
    };
  }
}

// The home keeps one unfinished transfer per caller. A restart discards it.
export class Transfers {
  readonly #pending = new Map<string, { upload: string; data: string; expires: number }>();
  receive(actor: Principal, input: unknown) {
    const refused = () => new PlannerError('validation', 'Send the checked folder again.');
    if (!is_record(input)) throw refused();
    const { upload, offset, part, last } = input;
    if (
      typeof upload !== 'string' ||
      upload.length !== 36 ||
      typeof part !== 'string' ||
      part.length > PART ||
      typeof last !== 'boolean'
    )
      throw refused();
    const key = actor.kind + '/' + actor.id;
    let size = part.length;
    for (const [id, p] of this.#pending) {
      if (p.expires < Date.now()) this.#pending.delete(id);
      else size += p.data.length;
    }
    const current = this.#pending.get(key);
    if (
      size > MAX ||
      (offset !== 0 && (!current || current.upload !== upload || current.data.length !== offset))
    )
      throw refused();
    const data = offset === 0 ? part : current!.data + part;
    if (!last) {
      this.#pending.set(key, { upload, data, expires: Date.now() + 300000 });
      return null;
    }
    this.#pending.delete(key);
    try {
      const files: unknown = JSON.parse(
        gunzipSync(Buffer.from(data, 'base64'), { maxOutputLength: MAX }).toString(),
      );
      return { files, digest: input.digest, report: input.report };
    } catch {
      throw refused();
    }
  }
}
