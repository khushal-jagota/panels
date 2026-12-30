import { workerData } from 'node:worker_threads';
import { createReadAccess } from '../core/database/index.ts';
import { answer_requests } from '../core/request_worker.ts';
import { MAX_ENVELOPE_BYTES } from './configuration.ts';
import { skill_bytes } from '../skills/personal.ts';

export interface SkillPart {
  machine: string;
  key: string;
  name: string;
  offset: number;
}
const database = createReadAccess(workerData);
const downloads = new Map<string, { key: string; bytes: Buffer; expiry: NodeJS.Timeout }>();

// A machine downloads one skill at a time. Share identical bytes across machines,
// but never evict a second machine's unfinished read when the first one advances.
answer_requests<SkillPart, Uint8Array<ArrayBuffer> | null>(
  ({ machine, key, name, offset }) => {
    const previous = downloads.get(machine);
    clearTimeout(previous?.expiry);
    downloads.delete(machine);
    let bytes = previous?.key === key ? previous.bytes : undefined;
    for (const other of downloads.values()) if (other.key === key) bytes = other.bytes;
    if (!bytes) {
      const row = database.read((sql) =>
        sql.get<{ source_text: string; files: string }>(
          'SELECT p.source_text,p.files FROM personal_skills p JOIN personal_skill_index i ON i.name=p.name WHERE p.name=? AND i.digest=?',
          [name, key],
        ),
      );
      if (!row) return null;
      bytes = skill_bytes(name, row.source_text, JSON.parse(row.files));
    }
    if (offset > bytes.length) return null;
    const part = new Uint8Array(bytes.subarray(offset, offset + MAX_ENVELOPE_BYTES));
    if (part.length === MAX_ENVELOPE_BYTES) {
      const expiry = setTimeout(() => downloads.delete(machine), 60000).unref();
      downloads.set(machine, { key, bytes, expiry });
    }
    return part;
  },
  (part) => (part ? [part.buffer] : []),
);
