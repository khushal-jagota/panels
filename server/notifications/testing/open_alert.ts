import { createDecipheriv, hkdfSync } from 'node:crypto';

/** What the iPhone app does with `sealed`, written apart from the code that locks it. */
export function open_alert(message_key: string, sealed: string): { text: string; bytes: number } {
  const all = Buffer.from(sealed, 'base64');
  if (all[0] !== 1) throw new Error('unknown version');
  const key = hkdfSync(
    'sha256',
    Buffer.from(message_key, 'hex'),
    Buffer.alloc(0),
    'rs-alert-lock-1',
    32,
  );
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key), all.subarray(1, 13));
  decipher.setAAD(Buffer.from('rs-alert-1'));
  decipher.setAuthTag(all.subarray(-16));
  const open = Buffer.concat([decipher.update(all.subarray(13, -16)), decipher.final()]);
  return { text: open.toString('utf8'), bytes: open.length };
}
