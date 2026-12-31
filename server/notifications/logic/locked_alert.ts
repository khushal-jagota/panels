/** The iPhone app opens this form. ios/RegularStaffTests/Fixtures/locked-alerts.json holds examples. */
import { createCipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 1;
const NONCE_BYTES = 12;
const BOUND_DATA = Buffer.from('rs-alert-1');
/** Every message is filled to one of these, so its real length stays hidden. */
export const LOCKED_ALERT_SIZES = [1024, 2048, 2800] as const;
export const LOCKED_ALERT_MAX_BYTES: number = LOCKED_ALERT_SIZES[2];

function derived_key(message_key: string, purpose: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(message_key, 'hex'), Buffer.alloc(0), purpose, 32),
  );
}
export function lock_alert(message_key: string, payload: Buffer): string {
  const size = LOCKED_ALERT_SIZES.find((bytes) => payload.length <= bytes);
  if (size === undefined) throw new Error('The alert is too long to lock');
  // A JSON reader ignores the spaces at the end.
  const filled = Buffer.alloc(size, ' ');
  payload.copy(filled);
  // The server and the alarm processes share the key and no counter, so each nonce is random.
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', derived_key(message_key, 'rs-alert-lock-1'), nonce);
  cipher.setAAD(BOUND_DATA);
  return Buffer.concat([
    Buffer.from([VERSION]),
    nonce,
    cipher.update(filled),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
}
/** A newer alert with the same tag replaces the older one, and the service cannot read the tag. */
export function locked_replace_id(message_key: string, tag: string): string {
  return createHmac('sha256', derived_key(message_key, 'rs-alert-replace-1'))
    .update(tag)
    .digest('hex');
}
