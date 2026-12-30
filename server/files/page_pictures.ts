import { open } from 'node:fs/promises';
import { file_type } from './mime.ts';

export interface PictureSize {
  width: number;
  height: number;
}
export interface PageFile {
  marker: string;
  size: number;
  picture?: PictureSize;
}

export function is_picture(name: string) {
  return /^image\/(?:jpeg|png|gif|webp|avif|bmp|heic|heif|tiff)$/.test(file_type(name).mime);
}
export function inline_picture(name: string, size: number) {
  return size <= 512 && is_picture(name);
}

/** Read the size without decoding the image or waiting for the whole file. */
export async function picture_size(path: string): Promise<PictureSize | undefined> {
  if (!is_picture(path)) return;
  const file = await open(path);
  try {
    const bytes = Buffer.alloc(16384);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    const b = bytes.subarray(0, bytesRead);
    if (b.length < 24) return;
    if (b.toString('ascii', 1, 4) === 'PNG')
      return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (b.toString('ascii', 0, 3) === 'GIF')
      return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    if (b.toString('ascii', 8, 12) === 'WEBP' && b.length >= 30) {
      switch (b.toString('ascii', 12, 16)) {
        case 'VP8X':
          return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
        case 'VP8 ':
          return { width: b.readUInt16LE(26) & 16383, height: b.readUInt16LE(28) & 16383 };
        case 'VP8L':
          return {
            width: 1 + (b.readUInt16LE(21) & 16383),
            height: 1 + ((b.readUInt32LE(21) >>> 14) & 16383),
          };
      }
    }
    if (b.readUInt16BE(0) !== 0xffd8) return;
    for (let at = 2; at + 9 <= b.length && b[at] === 255;) {
      const code = b[at + 1];
      if (code === 255) {
        at++;
        continue;
      }
      if (code >= 192 && code <= 207 && ![196, 200, 204].includes(code))
        return { height: b.readUInt16BE(at + 5), width: b.readUInt16BE(at + 7) };
      if (code === 218) break;
      at += 2 + b.readUInt16BE(at + 2);
    }
  } finally {
    await file.close();
  }
}

/** Keep the dimensions the author gave. One known side determines the other. */
export function picture_attributes(attributes: Map<string, string>, size?: PictureSize) {
  const out = attributes.has('loading') ? '' : ' loading="lazy"';
  const width = attributes.get('width'),
    height = attributes.get('height');
  if (!size?.width || !size.height || (width && height)) return out;
  if (width)
    return /^\d+$/.test(width)
      ? out + ' height="' + Math.round((Number(width) * size.height) / size.width) + '"'
      : out;
  if (height)
    return /^\d+$/.test(height)
      ? out + ' width="' + Math.round((Number(height) * size.width) / size.height) + '"'
      : out;
  return out + ' width="' + size.width + '" height="' + size.height + '"';
}
