import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase, createDatabaseFromSeed } from '../core/database/index.ts';
import { register_test_root } from '../core/test_paths.ts';
import { date_range, offset_date } from '../measures/logic/dates.ts';
import { read_values as read_dataset_values } from '../datasets/data/index.ts';
import { read_demanded } from '../measures/data.ts';
import { initialize_notifications } from '../notifications/data.ts';
import { NotificationLoop } from '../notifications/runtime.ts';

describe('datasets, measures, date_range, and notifications fast paths', () => {
  it('date_range matches offset_date across leap years, year boundaries, and single days', () => {
    for (const [first, last] of [
      ['2024-02-27', '2024-03-02'],
      ['2025-12-30', '2026-01-02'],
      ['2026-06-15', '2026-06-15'],
    ] as const) {
      const actual = date_range(first, last);
      const expected = actual.map((_, i) => offset_date(first, i));
      expect(actual).toEqual(expected);
    }
  });

  it('batches dataset reads (bounded and unbounded), measure hydration, and skips idle notification writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'r4-srv-fast-'));
    register_test_root(dir);
    const dbPath = join(dir, 'planner.db');
    const seed = JSON.parse(
      readFileSync(new URL('../core/database/application_schema.json', import.meta.url), 'utf8'),
    );
    createDatabaseFromSeed(dbPath, seed, () => {});
    const db = createDatabase(dbPath);
    const now = 1767225600;
    try {
      db.write((tx) => {
        initialize_notifications(tx, now);
        tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('p1','Proj',?,?)", [
          now,
          now,
        ]);
        tx.run(
          "INSERT OR REPLACE INTO managers(id,title,recap,page,page_revision,manager_backend,manager_model,settled,created_at,updated_at,sidebar_position) VALUES('chief','The Boss','',NULL,0,'claude','opus',0,?,?,0)",
          [now, now],
        );
        tx.run(
          "INSERT INTO measure_sources(id,name,project_id,account,responsible_kind,responsibility_revision,enabled,source_revision,script_revision_counter,created_at,updated_at) VALUES('src1','Source','p1','acct','chief',1,0,1,1,?,?)",
          [now, now],
        );
        tx.run(
          `INSERT INTO datasets(id,project_id,source_id,name,timezone,dimensions,fields,definition_revision,created_at,updated_at)
           VALUES('ds1','p1','src1','Sales','UTC','[{"name":"region","label":"Region"}]','[{"name":"revenue","label":"Revenue","unit":"usd","kind":"amount"}]',1,?,?)`,
          [now, now],
        );
        tx.run(
          "INSERT INTO measures(id,project_id,name,unit,origin,kind,timezone,source_id,definition_revision,created_at,updated_at) VALUES('m1','p1','M1','count','taken','reading','UTC','src1',1,?,?)",
          [now, now],
        );
        const outputs = JSON.stringify([
          {
            measure_id: 'm1',
            name: 'M1',
            unit: 'count',
            kind: 'reading',
            timezone: 'UTC',
            period: null,
          },
        ]);
        for (const [idx, day] of ['2025-01-01', '2025-01-02', '2025-01-03'].entries()) {
          const runId = `run_${idx}`;
          tx.run(
            "INSERT INTO measure_source_runs(id,source_id,mode,trigger,status,source_revision,script_revision,script_sha256,frozen_at,required_outputs,created_at,started_at,finished_at) VALUES(?,'src1','collection','manual','succeeded',1,1,'sha',?,?,?,?,?)",
            [runId, now + idx, outputs, now + idx, now + idx, now + idx],
          );
          tx.run(
            "INSERT INTO dataset_results(dataset_id,date,run_id,definition_revision,output,collected_at,query_end_at) VALUES('ds1',?,?,1,'{}',?,?)",
            [day, runId, now + idx, now + idx],
          );
          for (const reg of ['eu', 'us']) {
            tx.run(
              "INSERT INTO dataset_rows(dataset_id,date,dimension_key,dimensions,field_values) VALUES('ds1',?,?,?,?)",
              [day, reg, JSON.stringify({ region: reg }), JSON.stringify({ revenue: 10 + idx })],
            );
          }
          tx.run(
            "INSERT INTO measure_observations(measure_id,date,value,run_id,observed_at,definition_revision) VALUES('m1',?,?,?,?,1)",
            [day, 100 + idx, runId, now + idx],
          );
        }
      });

      db.read((sql) => {
        const unbounded = read_dataset_values(
          sql,
          {
            dataset_ids: ['ds1'],
            first_date: '2025-01-01',
            last_date: '2025-01-03',
          },
          now,
        );
        expect(unbounded.results).toHaveLength(3);
        expect(unbounded.results.reduce((s, r) => s + r.rows.length, 0)).toBe(6);

        const bounded = read_dataset_values(
          sql,
          {
            dataset_ids: ['ds1'],
            first_date: '2025-01-01',
            last_date: '2025-01-03',
            limit: 3,
          },
          now,
        );
        expect(bounded.results.reduce((s, r) => s + r.rows.length, 0)).toBe(3);
        expect(bounded.truncated).toBe(true);
        expect(bounded.matching_rows).toBe(6);

        const defs = new Map([
          [
            'm1',
            {
              id: 'm1',
              project_id: 'p1',
              name: 'M1',
              unit: 'count',
              origin: 'taken' as const,
              kind: 'reading' as const,
              timezone: 'UTC',
              period: null,
              source_id: 'src1',
              formula: null,
              definition_revision: 1,
              write_revision: 0,
              created_at: now,
              updated_at: now,
              manual_manager_id: null,
            },
          ],
        ]);
        const pairs = new Map(
          ['2025-01-01', '2025-01-02', '2025-01-03'].map((day) => [
            `m1\0${day}`,
            { measure_id: 'm1', date: day },
          ]),
        );
        const obs = read_demanded(sql, pairs, defs);
        expect(obs.size).toBe(3);
        expect(obs.get('m1\x002025-01-02')?.value).toBe(101);
      });

      let writeCount = 0;
      const origWrite = db.write.bind(db);
      const wrappedDb = Object.assign(Object.create(Object.getPrototypeOf(db)), db, {
        write: (...args: unknown[]) => {
          writeCount += 1;
          return (origWrite as (...a: unknown[]) => unknown)(...args);
        },
      });
      const loop = new NotificationLoop({
        database: wrappedDb,
        clock: {
          nowUnix: () => now,
          nowDate: () => new Date(now * 1000),
          nowIso: () => new Date(now * 1000).toISOString(),
          nowMs: () => now * 1000,
        } as never,
        adapter: { send: async () => ({ status: 'sent' }) } as never,
        apns_adapter: null,
        canonical_origin: 'https://localhost',
      });
      await loop.poll_once();
      expect(writeCount).toBe(0);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
