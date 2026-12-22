import { createHash } from 'node:crypto';
import type { ResourceSnapshot } from './contracts.ts';

/** The revision check builds the body to compare it, so this suits cheap bodies only. */
export function content_snapshot(body: unknown, shown: unknown = body): ResourceSnapshot {
  const revision = createHash('sha256').update(JSON.stringify(shown)).digest('hex');
  return { revision, read: () => body };
}
