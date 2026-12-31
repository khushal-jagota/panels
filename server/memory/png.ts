import { crc32, deflateSync, inflateSync } from 'node:zlib';

/** Four bytes for each point: red, green, blue, and one that is not used. */
export interface Points {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}
export function png({ data, width, height }: { data: Uint8Array; width: number; height: number }) {
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0, to = 0; y < height; y++) {
    to++;
    for (let x = 0, at = y * width * 4; x < width; x++, at += 4) {
      rows[to++] = data[at]!;
      rows[to++] = data[at + 1]!;
      rows[to++] = data[at + 2]!;
    }
  }
  const part = (name: string, bytes: Buffer) => {
    const whole = Buffer.alloc(12 + bytes.length);
    whole.writeUInt32BE(bytes.length);
    whole.write(name, 4);
    bytes.copy(whole, 8);
    whole.writeUInt32BE(crc32(whole.subarray(4, 8 + bytes.length)), 8 + bytes.length);
    return whole;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    part('IHDR', header),
    part('IDAT', deflateSync(rows)),
    part('IEND', Buffer.alloc(0)),
  ]);
}

/** Reads the PNG that GBrain makes of a photo: eight bits a color, red, green, blue and cover. */
export function points_of(file: Buffer): Points {
  const parts: Buffer[] = [];
  let header: Buffer | undefined;
  for (let at = 8; at + 12 <= file.length; at += 12 + file.readUInt32BE(at)) {
    const body = file.subarray(at + 8, at + 8 + file.readUInt32BE(at));
    const name = file.toString('latin1', at + 4, at + 8);
    if (name === 'IHDR') header = body;
    if (name === 'IDAT') parts.push(body);
  }
  if (!header || header.readUInt32BE(8) !== 0x08060000 || header[12] !== 0)
    throw new Error('GBrain made a picture of another kind');
  const [width, height] = [header.readUInt32BE(0), header.readUInt32BE(4)];
  const row = width * 4;
  const packed = inflateSync(Buffer.concat(parts), { maxOutputLength: height * (row + 1) });
  if (packed.length !== height * (row + 1)) throw new Error('The picture of GBrain is not whole');
  const data = new Uint8Array(height * row);
  // Each row says how it differs from the points on the left and above. PNG has five ways.
  for (let y = 0; y < height; y++) {
    const from = y * (row + 1);
    const way = packed[from];
    for (let x = 0, to = y * row; x < row; x++, to++) {
      const left = x < 4 ? 0 : data[to - 4]!;
      const up = y === 0 ? 0 : data[to - row]!;
      const corner = x < 4 || y === 0 ? 0 : data[to - row - 4]!;
      let guess = way === 1 ? left : way === 2 ? up : way === 3 ? (left + up) >> 1 : 0;
      if (way === 4) {
        const [a, b, c] = [up - corner, left - corner, left + up - 2 * corner].map(Math.abs);
        guess = a! <= b! && a! <= c! ? left : b! <= c! ? up : corner;
      }
      data[to] = packed[from + 1 + x]! + guess;
    }
  }
  return { data, width, height };
}
/** Joins neighbors until the picture has at most this many points. */
export function smaller(points: Points, most: number): Points {
  const by = Math.sqrt((points.width * points.height) / most);
  if (by <= 1) return points;
  const width = Math.max(1, Math.floor(points.width / by));
  const height = Math.max(1, Math.floor(points.height / by));
  const data = new Uint8Array(width * height * 4);
  const edge = (n: number, all: number, parts: number) => Math.floor((n * all) / parts);
  for (let y = 0, to = 0; y < height; y++) {
    const [top, bottom] = [edge(y, points.height, height), edge(y + 1, points.height, height)];
    for (let x = 0; x < width; x++, to += 4) {
      const [left, right] = [edge(x, points.width, width), edge(x + 1, points.width, width)];
      let [red, green, blue] = [0, 0, 0];
      for (let row = top; row < bottom; row++)
        for (let column = left; column < right; column++) {
          const at = (row * points.width + column) * 4;
          red += points.data[at]!;
          green += points.data[at + 1]!;
          blue += points.data[at + 2]!;
        }
      const count = (bottom - top) * (right - left);
      data.set([red / count, green / count, blue / count], to);
    }
  }
  return { data, width, height };
}
