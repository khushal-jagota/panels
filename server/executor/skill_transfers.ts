import { setImmediate as yield_turn } from 'node:timers/promises';
import { RequestWorker } from '../core/request_worker.ts';
import type { SkillPart } from './skill_parts.ts';
import { MAX_ENVELOPE_BYTES } from './configuration.ts';
import { PlannerError } from '../core/contracts.ts';
import { createHash } from 'node:crypto';
import type { Database } from '../core/database/contracts.ts';
export function skill_set(database: Database, machine: string) {
  const entries = database.read((sql) =>
    sql.all<{ name: string; digest: string; shared_folder: string | null }>(
      `SELECT name,digest,CASE WHEN source_machine=? THEN shared_folder END AS shared_folder
    FROM personal_skill_index WHERE NOT EXISTS (SELECT 1 FROM managed_skills WHERE skill_name=name COLLATE NOCASE) ORDER BY name`,
      [machine],
    ),
  );
  const index = Buffer.from(
    JSON.stringify(
      entries.map(({ name, digest, shared_folder }) => ({
        name,
        digest,
        ...(shared_folder ? { shared_folder } : {}),
      })),
    ),
  );
  const version = createHash('sha256').update(index).digest('hex');
  return { version, index, entries, names: entries.map((entry) => entry.name) };
}

export function skill_downloads(database: Database, path: string | undefined) {
  const parts = new RequestWorker<SkillPart, Uint8Array | null>(
    new URL('./skill_parts.ts', import.meta.url),
    { workerData: path },
  );
  return {
    stop: () => parts.stop(),
    async read(machine: string, key: string, start: number) {
      const { version, index, entries } = skill_set(database, machine);

      if (!Number.isSafeInteger(start) || start < 0)
        throw new PlannerError('validation', 'Invalid skill offset.');
      const entry = entries.find((item) => item.digest === key);
      const data =
        key === 'current'
          ? Buffer.from(version)
          : key === version
            ? index.subarray(start, start + MAX_ENVELOPE_BYTES)
            : entry
              ? await parts.ask({ machine, key, name: entry.name, offset: start })
              : null;
      if (!data) throw new PlannerError('not_found', 'Skill version changed.');
      // Give other requests a turn even when both readers immediately request the next part.
      if (entry) await yield_turn();
      return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    },
  };
}
