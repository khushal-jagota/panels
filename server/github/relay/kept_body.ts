/** The body of one request, which can go out again when the first try did nothing. */
import { Readable } from 'node:stream';

/** A larger push cannot start again here. Git then says that the push failed. */
const KEPT_BYTES = 16 * 1024 * 1024;

export class KeptBody {
  /** All that came from the program so far. */
  bytes = 0;
  private readonly source: AsyncIterator<Buffer>;
  private readonly chunks: Buffer[] = [];
  /** Chunks at the start that are not kept any more. */
  private dropped = 0;
  private ended = false;
  private reading: Promise<void> | null = null;
  constructor(source: Readable) {
    this.source = source.iterator({ destroyOnReturn: false });
  }
  get whole(): boolean {
    return this.dropped === 0;
  }
  /** From the start. The stream before it takes nothing more. */
  again(): Readable {
    return Readable.from(this.from_start(), { objectMode: false });
  }
  private async *from_start(): AsyncGenerator<Buffer> {
    if (!this.whole) throw new Error('The start of this request is gone.');
    for (let index = 0; ; index += 1) {
      while (index >= this.dropped + this.chunks.length) {
        if (this.ended) return;
        // Both streams can wait here for the same piece, so only one of them reads it.
        await (this.reading ??= this.read().finally(() => (this.reading = null)));
      }
      const chunk = this.chunks[index - this.dropped];
      if (chunk === undefined) return;
      if (this.bytes > KEPT_BYTES)
        this.dropped += this.chunks.splice(0, index - this.dropped + 1).length;
      yield chunk;
    }
  }
  private async read(): Promise<void> {
    const { done, value } = await this.source.next();
    if (done) this.ended = true;
    else {
      this.bytes += value.length;
      this.chunks.push(value);
    }
  }
}
