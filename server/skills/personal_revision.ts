import { createHash } from 'node:crypto';

export function skill_revision(text: string, files: readonly string[]): string {
  return createHash('sha256')
    .update(JSON.stringify([text, [...files].sort()]))
    .digest('hex');
}

export function reserved_skill_name(name: string): boolean {
  return /^(?:panels(?:-|$)|probe-worker$|synced$)/i.test(name);
}
