import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  createDatabase,
  createDatabaseFromSeed,
  type ApplicationSchemaSeed,
} from '../core/database/index.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { read_open_findings, StallChecker } from '../stalls/checker.ts';
import { ProcessWaitRegistry } from '../stalls/registry.ts';
import { bootstrap_application } from './bootstrap.ts';

test('a fresh install holds only the Home machine, and a wait with no machine belongs to it while a Mac is away', () => {
  const root = mkdtempSync(join(tmpdir(), 'panels-bootstrap-'));
  try {
    const path = join(root, 'planning.db');
    const seed = JSON.parse(
      readFileSync(new URL('../core/database/application_schema.json', import.meta.url), 'utf8'),
    ) as ApplicationSchemaSeed;
    createDatabaseFromSeed(path, seed, (tx) => bootstrap_application(tx, 0)).close();
    const database = createDatabase(path);
    try {
      expect(
        database.read((sql) => ({
          machines: sql.all('SELECT machine_id FROM machines'),
          credentials: sql.all('SELECT machine_id FROM machine_executor_credentials'),
        })),
      ).toEqual({ machines: [{ machine_id: HOME_MACHINE_ID }], credentials: [] });
      let now_ms = 3_600_000;
      const waits = new ProcessWaitRegistry(() => now_ms);
      const checker = new StallChecker(
        database,
        waits,
        () => [],
        () => now_ms,
      );
      expect(checker.check_once()).toEqual([]);
      expect(database.read((sql) => sql.all('SELECT finding_key FROM stall_findings'))).toEqual([]);

      const started_ms = now_ms;
      waits.track('machine_cancel_retirement', 'child', { detail: 'No machine is named' });
      now_ms += 300_000;
      database.write((tx) => {
        tx.run(
          "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES(?,'Mac','laptop','jade',0)",
          [ORIGINAL_MAC_MACHINE_ID],
        );
        for (const [machine_id, last_lease_ms] of [
          [HOME_MACHINE_ID, now_ms],
          [ORIGINAL_MAC_MACHINE_ID, 0],
        ])
          tx.run(
            'INSERT INTO machine_presence(machine_id,last_contact_at_ms,last_lease_at_ms,continuous_since_ms) VALUES(?,?,?,0)',
            [machine_id, last_lease_ms, last_lease_ms],
          );
        // An earlier version did not name the machine of this alarm. It is not the Home machine's.
        tx.run(
          "INSERT INTO stall_findings VALUES('machine_lease_failing:machine','machine_lease_failing',NULL,NULL,NULL,'old',?,?,NULL)",
          [now_ms, now_ms],
        );
      });
      checker.check_once();
      expect(
        database
          .read(read_open_findings)
          .map(({ finding_key, stalled_since_ms }) => ({ finding_key, stalled_since_ms })),
      ).toEqual([
        {
          finding_key: `machine_cancel_retirement:machine=${HOME_MACHINE_ID}:child`,
          stalled_since_ms: started_ms,
        },
      ]);
    } finally {
      database.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
