import { Transform } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

/** Only LF and CRLF end records. Node readline also breaks on valid JSON string contents. */
export function read_records(input: NodeJS.ReadableStream) {
  const decoder = new StringDecoder();
  let pending = '';
  const records = new Transform({
    readableObjectMode: true,
    transform(chunk: Buffer, _encoding, done) {
      const text = decoder.write(chunk);
      let start = 0;
      for (;;) {
        const end = text.indexOf('\n', start);
        if (end < 0) break;
        const line = pending + text.slice(start, end);
        pending = '';
        this.push(line.endsWith('\r') ? line.slice(0, -1) : line);
        if (this.destroyed) return done();
        start = end + 1;
      }
      pending += text.slice(start);
      done();
    },
    flush(done) {
      pending += decoder.end();
      if (pending) this.push(pending);
      done();
    },
  });
  // The caller owns the file or duplex socket, even when it stops after one record.
  const fail = (error: Error) => records.destroy(error);
  const closed = () => {
    if (!records.writableEnded) records.destroy();
  };
  input.once('error', fail);
  input.once('close', closed);
  records.once('close', () => {
    input.off('error', fail);
    input.off('close', closed);
    input.unpipe(records);
  });
  return input.pipe(records);
}
