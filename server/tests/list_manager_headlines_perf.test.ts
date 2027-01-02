import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabase, createDatabaseFromSeed } from '../core/database/index.ts';
import { register_test_root } from '../core/test_paths.ts';
import { list_ticket_summaries_by_flags } from '../tickets/views.ts';
import {
  list_managers,
  list_manager_summaries,
  manager_detail,
  read_manager_workspace,
} from '../managers/views.ts';
import { headlines_json, headlines_revision } from '../pages/headlines.ts';
import {
  initialCodexScanState,
  parseCodexLine,
} from '../drivers/codex/runtime/transcript_parser.ts';

const WORKFLOW_JSON = JSON.stringify({
  label: 'Coding',
  guidance: 'Code cleanly.',
  specialist_skill: null,
  stages: [
    {
      id: 'needs_plan',
      label: 'Plan',
      gating_field: 'plan',
      is_terminal: false,
      ownership_mode: 'worker',
      instructions: 'Plan',
    },
    {
      id: 'done',
      label: 'Done',
      gating_field: null,
      is_terminal: true,
      ownership_mode: null,
      instructions: '',
    },
  ],
  fields: [{ id: 'plan', label: 'Plan' }],
});

describe('list, manager, headlines, and codex parser fast paths', () => {
  it('matches list_managers, list_manager_summaries, workspace blocks, ticket paging, and headlines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'r3-fast-paths-'));
    register_test_root(dir);
    const dbPath = join(dir, 'planner.db');
    const seed = JSON.parse(
      readFileSync(new URL('../core/database/application_schema.json', import.meta.url), 'utf8'),
    );
    createDatabaseFromSeed(dbPath, seed, () => {});
    const db = createDatabase(dbPath);
    try {
      const now = 1700000000;
      const pageWithEmoji = JSON.stringify({
        headline: { block_id: 'hl_1', deadline: null },
        blocks: [
          {
            id: 'hl_1',
            type: 'checklist',
            title: 'Ship 🚀',
            items: [{ id: 'i1', text: 'Done', checked: false }],
          },
        ],
      });
      const plainPage = JSON.stringify({
        blocks: [{ id: 'b1', type: 'text', text: 'Plain text ✨' }],
      });

      db.write((tx) => {
        tx.run(
          "INSERT OR IGNORE INTO machines(machine_id,name,icon,color,is_home) VALUES('75a49e78-97de-4e28-8dc5-79646761c46f','VPS 1','server','blue',1)",
        );
        tx.run(
          "INSERT OR REPLACE INTO managers(id,title,recap,page,page_revision,manager_backend,manager_model,settled,created_at,updated_at,sidebar_position) VALUES('chief','The Boss','',?,2,'claude','opus',0,?,?,0)",
          [plainPage, now, now],
        );
        tx.run(
          "INSERT INTO managers(id,title,recap,page,page_revision,manager_backend,manager_model,settled,created_at,updated_at,sidebar_position) VALUES('m_1','Alpha','Recap A',?,3,'claude','opus',0,?,?,1)",
          [pageWithEmoji, now, now],
        );
        tx.run(
          "INSERT INTO managers(id,title,recap,page,page_revision,manager_backend,manager_model,settled,created_at,updated_at,sidebar_position) VALUES('m_2','Beta','Recap B',?,1,'claude','opus',0,?,?,2)",
          [plainPage, now, now],
        );
        for (let i = 0; i < 6; i++) {
          const id = `t_done_${i}`;
          tx.run(
            `INSERT INTO tickets(id,title,recap,manager_id,stage,ceiling,is_backlogged,done_at,workflow_json,stage_reviewers,field_values,created_at,updated_at,employee_backend,worker_type)
             VALUES(?,?,?,'m_1','done','done',0,?,?,'{}','{}',?,?,'claude',NULL)`,
            [id, `Done ${i}`, '', now + i, WORKFLOW_JSON, now + i, now + i],
          );
          tx.run("INSERT INTO navigation_records(kind,id,value) VALUES('ticket',?,?)", [
            id,
            JSON.stringify({
              id,
              title: `Done ${i}`,
              manager_kind: 'manager',
              manager_id: 'm_1',
              stage: 'done',
              ticket_status: 'Done',
              terminal: true,
              is_backlogged: false,
              updated_at: now + i,
              recap: '',
              recap_preview: '',
              recap_updated_at: null,
              recap_stage_changed: false,
              project_id: null,
              machine_id: null,
              locale: null,
              worker_type: null,
            }),
          ]);
        }
        tx.run(
          `INSERT INTO tickets(id,title,recap,manager_id,stage,ceiling,is_backlogged,workflow_json,stage_reviewers,field_values,created_at,updated_at,employee_backend,worker_type)
           VALUES('t_a','Blocker','','m_1','needs_plan','needs_plan',0,?,'{"needs_plan":null}','{}',?,?,'claude',NULL)`,
          [WORKFLOW_JSON, now, now],
        );
        tx.run(
          `INSERT INTO tickets(id,title,recap,manager_id,stage,ceiling,is_backlogged,workflow_json,stage_reviewers,field_values,created_at,updated_at,employee_backend,worker_type)
           VALUES('t_b','Blocked','','m_1','needs_plan','needs_plan',0,?,'{"needs_plan":null}','{}',?,?,'claude',NULL)`,
          [WORKFLOW_JSON, now + 1, now + 1],
        );
        tx.run(
          "INSERT INTO ticket_blocks(blocking_ticket_id,blocked_ticket_id) VALUES('t_a','t_b')",
        );
      });

      db.read((sql) => {
        const listed = list_managers(sql, null, false);
        expect(listed).toEqual([manager_detail(sql, 'm_1'), manager_detail(sql, 'm_2')]);

        const summaries = list_manager_summaries(
          sql,
          { limit: 10, offset: 0 },
          { project_id: null, search: null, settled: null, archived: false },
        );
        expect(summaries.managers.map((m) => m.id)).toEqual(['m_1', 'm_2']);
        expect(summaries.page.match_count).toBe(2);

        const ws = read_manager_workspace(sql, 'm_1');
        const byId = new Map(ws.tickets.map((t) => [t.id, t]));
        expect(byId.get('t_a')?.blocked).toBe(false);
        expect(byId.get('t_b')?.blocked).toBe(true);

        const paged = list_ticket_summaries_by_flags(
          sql,
          { limit: 2, offset: 2 },
          {
            manager: { kind: 'manager', id: 'm_1' },
            ticket_statuses: [],
            excluded_ticket_statuses: [],
            is_backlogged: null,
            include_terminal: true,
            active: false,
            stages: ['done'],
            excluded_stages: [],
            worker_types: [],
            search: null,
          },
          null,
          'm_1',
        );
        expect(paged.page.match_count).toBe(6);
        expect(paged.page.complete).toBe(false);
        expect(paged.tickets.map((t) => t.id)).toEqual(['t_done_3', 't_done_2']);

        const nowDate = new Date('2027-01-02T12:00:00Z');
        expect(headlines_revision(sql, nowDate)).toBe('2027-01-02|0|m_1@3');
        expect(headlines_json(sql, nowDate).headlines.map((h) => h.holder_id)).toEqual(['m_1']);
      });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses Codex lines with native JSON.parse and suppresses consecutive duplicate token_count payloads', () => {
    const state = initialCodexScanState();
    expect(
      parseCodexLine(
        JSON.stringify({
          type: 'turn_context',
          payload: { model: 'o3-mini' },
          timestamp: '2027-01-02T12:00:00.000Z',
        }),
        state,
      ),
    ).toBeNull();
    const tokenLine = JSON.stringify({
      type: 'event_msg',
      timestamp: '2027-01-02T12:00:01.000Z',
      payload: {
        type: 'token_count',
        info: {
          last_token_usage: {
            input_tokens: 1000,
            cached_input_tokens: 200,
            output_tokens: 50,
            total_tokens: 1050,
          },
          total_token_usage: { input_tokens: 1000, output_tokens: 50 },
        },
      },
    });
    const first = parseCodexLine(tokenLine, state);
    expect(first?.totals.uncachedInputTokens).toBe(800);
    expect(parseCodexLine(tokenLine, state)).toBeNull();
    expect(parseCodexLine('{invalid json', state)).toBeNull();
  });
});
