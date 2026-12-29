/**
 * A command can print a credential value that it read, and its output becomes a proposal body.
 * Machine code keeps each value that it passed to a run, in memory only, and replaces it with
 * `[redacted:NAME]` in the run's output and log before either is written. Only exact bytes match:
 * a value that the command encodes, such as in base64, is not found. The shell's `$(…)` removes
 * the newlines at the end of a value, so the value without them matches too.
 */

interface Secret {
  readonly name: string;
  readonly bytes: Buffer;
}
/** A masked byte range and the name its marker shows. */
interface Masked {
  start: number;
  end: number;
  name: string;
}

/** The length of the longest end of `text` that starts `value` and does not complete it. */
function started(text: Buffer, value: Buffer): number {
  for (let length = Math.min(value.length - 1, text.length); length > 0; length--)
    if (text.subarray(text.length - length).equals(value.subarray(0, length))) return length;
  return 0;
}

/** The values that one run has read, by the name it read them under. */
export class RunSecrets {
  private values: Secret[] = [];
  add(name: string, value: string): void {
    for (const text of [value, value.replace(/[\r\n]+$/, '')]) {
      const bytes = Buffer.from(text);
      if (bytes.length === 0 || this.values.some((known) => known.bytes.equals(bytes))) continue;
      this.values = [...this.values, { name, bytes }];
    }
  }
  /** How many bytes at the end of `text` can be the start of a value. */
  started(text: Buffer): number {
    return Math.max(0, ...this.values.map(({ bytes }) => started(text, bytes)));
  }
  /**
   * Every byte range of `text` that is part of a value. Overlapping or nested values merge, so
   * they are masked whole. Values that only touch stay apart, as they do in two chunks. With
   * `partial_tail`, the end of `text` that starts a value is masked too.
   */
  masked(text: Buffer, partial_tail: boolean): Masked[] {
    const found: Masked[] = [];
    for (const { name, bytes } of this.values) {
      for (let at = text.indexOf(bytes); at >= 0; at = text.indexOf(bytes, at + 1))
        found.push({ start: at, end: at + bytes.length, name });
      const length = partial_tail ? started(text, bytes) : 0;
      if (length > 0) found.push({ start: text.length - length, end: text.length, name });
    }
    found.sort((left, right) => left.start - right.start || right.end - left.end);
    const merged: Masked[] = [];
    for (const range of found) {
      const last = merged.at(-1);
      if (last !== undefined && range.start < last.end) last.end = Math.max(last.end, range.end);
      else merged.push({ ...range });
    }
    return merged;
  }
  /** A whole text with each complete value replaced. A text with no value returns unchanged. */
  redacted(text: string): string {
    const bytes = Buffer.from(text);
    const masked = this.masked(bytes, false);
    return masked.length === 0 ? text : with_markers(bytes, bytes.length, masked).toString();
  }
}

/** The first `end` bytes of `text`, with a marker in place of each masked range. */
function with_markers(text: Buffer, end: number, masked: readonly Masked[]): Buffer {
  const parts: Buffer[] = [];
  let from = 0;
  for (const range of masked) {
    if (range.start >= end) break;
    parts.push(text.subarray(from, range.start), Buffer.from(`[redacted:${range.name}]`));
    from = range.end;
  }
  parts.push(text.subarray(from, end));
  return Buffer.concat(parts);
}

/**
 * One output stream of a run. It holds back raw bytes that could still be part of a value, and
 * masks only what it lets out, so a value split across chunks is still found whole.
 */
export class RedactedStream {
  private held = Buffer.alloc(0);
  private ended = false;
  private readonly secrets: RunSecrets;
  private readonly sink: (chunk: Buffer) => void;
  constructor(secrets: RunSecrets, sink: (chunk: Buffer) => void) {
    this.secrets = secrets;
    this.sink = sink;
  }
  write(chunk: Buffer): void {
    // Output that arrives after the end has no file to go to.
    if (this.ended) return;
    const text = Buffer.concat([this.held, chunk]);
    const masked = this.secrets.masked(text, false);
    // The start of a value waits for the rest of it. Everything before it goes out at once, so a
    // reader of a live command sees each line when it comes.
    let cut = text.length - this.secrets.started(text);
    for (const range of masked) if (range.start < cut && range.end > cut) cut = range.start;
    this.emit(text, cut, masked);
    this.held = Buffer.from(text.subarray(cut));
  }
  end(): void {
    if (this.ended) return;
    this.ended = true;
    // A command stopped while it printed a value leaves its start here. That is masked too.
    this.emit(this.held, this.held.length, this.secrets.masked(this.held, true));
    this.held = Buffer.alloc(0);
  }
  private emit(text: Buffer, cut: number, masked: readonly Masked[]): void {
    if (cut === 0) return;
    this.sink(with_markers(text, cut, masked));
  }
}
