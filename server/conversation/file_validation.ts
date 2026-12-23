import { posix } from 'node:path';
import { MEDIA_TYPES } from '../shared/conversation.ts';
export { MAX_CONVERSATION_IMAGE_BYTES } from '../shared/conversation.ts';
export function validated_image_media_type(payload: Buffer): string {
  if (payload.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (payload.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(payload.subarray(0, 6).toString())) return 'image/gif';
  if (payload.subarray(0, 4).toString() === 'RIFF' && payload.subarray(8, 12).toString() === 'WEBP')
    return 'image/webp';
  throw new Error('unsupported or invalid conversation image');
}
export function known_safe_file_media_type(file_name: string): string {
  return MEDIA_TYPES[posix.extname(file_name).toLowerCase()] ?? 'application/octet-stream';
}
