/** Compares saved credentials of two login folders. No value leaves this file. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** A list is null if a part of it cannot be read. Null: nobody can say. */
export function share_a_credential(
  first: readonly string[] | null,
  second: readonly string[] | null,
): boolean | null {
  if (first === null || second === null) return null;
  if (first.length === 0 || second.length === 0) return false;
  const key = randomBytes(32);
  const digest = (secret: string): Buffer => createHmac('sha256', key).update(secret).digest();
  const marked = first.map(digest);
  return second.some((secret) => {
    const candidate = digest(secret);
    return marked.some((held) => timingSafeEqual(held, candidate));
  });
}
