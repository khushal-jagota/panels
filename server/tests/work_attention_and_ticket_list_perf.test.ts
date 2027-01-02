import Fastify from 'fastify';
import type { FastifyRequest } from 'fastify';
import { expect, test } from 'vitest';
import { registerArea } from '../core/authority/register.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { routes as tickets } from '../tickets/routes.ts';
import { routes as managers } from '../managers/routes.ts';
import { routes as versions } from '../resource_versions/routes.ts';
import { apply_work_attention } from '../work_attention.ts';
import { ChiefResources } from '../worker_settings/resource_versions.ts';
import { write_starting_file } from '../starting_files/data.ts';
import { create, fixture, fixture_path, manager } from './ticket_fixture.ts';

const owner = { kind: 'owner', id: 'owner' };

async function setup() {
  const database = fixture();
  const [machineA, machineB] = database
    .read((sql) =>
      sql.all<{ machine_id: string }>('SELECT machine_id FROM machines ORDER BY machine_id'),
    )
    .map((r) => r.machine_id);
  const mgrA = manager(database, 'Manager A');
  const mgrB = manager(database, 'Manager B');

  const specs = [
    {
      name: 'live_coding_vylo_mac',
      manager_id: mgrA,
      project_id: 'project_vylo',
      machine_id: machineA!,
      worker_type: 'coding',
      stage: 'needs_brief',
      is_backlogged: false,
      ticket_status: 'agent_owned',
      blocked: false,
      updated_at: 100,
    },
    {
      name: 'live_coding_vylo_other_blocked',
      manager_id: mgrA,
      project_id: 'project_vylo',
      machine_id: machineB!,
      worker_type: 'coding',
      stage: 'needs_brief',
      is_backlogged: false,
      ticket_status: 'blocked',
      blocked: true,
      updated_at: 110,
    },
    {
      name: 'live_research_other_mac',
      manager_id: mgrA,
      project_id: 'project_other',
      machine_id: machineA!,
      worker_type: 'research',
      stage: 'needs_brief',
      is_backlogged: false,
      ticket_status: 'empty',
      blocked: false,
      updated_at: 120,
    },
    {
      name: 'backlog_coding_vylo_mac',
      manager_id: mgrA,
      project_id: 'project_vylo',
      machine_id: machineA!,
      worker_type: 'coding',
      stage: 'needs_brief',
      is_backlogged: true,
      ticket_status: 'empty',
      blocked: false,
      updated_at: 130,
    },
    {
      name: 'backlog_research_other_other',
      manager_id: mgrA,
      project_id: 'project_other',
      machine_id: machineB!,
      worker_type: 'research',
      stage: 'needs_brief',
      is_backlogged: true,
      ticket_status: 'empty',
      blocked: false,
      updated_at: 140,
    },
    {
      name: 'done_coding_vylo_mac',
      manager_id: mgrA,
      project_id: 'project_vylo',
      machine_id: machineA!,
      worker_type: 'coding',
      stage: 'done',
      is_backlogged: false,
      ticket_status: 'empty',
      blocked: false,
      updated_at: 150,
      done_at: 500,
    },
    {
      name: 'done_and_backlogged_research_vylo_other',
      manager_id: mgrA,
      project_id: 'project_vylo',
      machine_id: machineB!,
      worker_type: 'research',
      stage: 'done',
      is_backlogged: true,
      ticket_status: 'empty',
      blocked: false,
      updated_at: 160,
      done_at: 510,
    },
    {
      name: 'broken_done_unknown_type_vylo_mac',
      manager_id: mgrA,
      project_id: 'project_vylo',
      machine_id: machineA!,
      worker_type: 'unknown_broken_type',
      stage: 'done',
      is_backlogged: true,
      ticket_status: 'errored',
      blocked: false,
      integrity_error: { reason: 'PlannerError: unknown worker type (worker_type)' },
      updated_at: 170,
    },
    {
      name: 'mgrB_done_only',
      manager_id: mgrB,
      project_id: 'project_other',
      machine_id: machineA!,
      worker_type: 'coding',
      stage: 'done',
      is_backlogged: false,
      ticket_status: 'empty',
      blocked: false,
      updated_at: 180,
      done_at: 520,
    },
  ];

  const ids: Record<string, string> = {};
  for (const spec of specs) {
    const ticket = create(database, {
      title: spec.name,
      manager_id: spec.manager_id,
      worker_type: spec.worker_type === 'unknown_broken_type' ? 'coding' : spec.worker_type,
    });
    ids[spec.name] = ticket.id;
    database.write((tx) => {
      tx.run(
        `UPDATE tickets
         SET stage=?, is_backlogged=?, project_id=?, machine_id=?, worker_type=?,
             done_at=?, created_at=?, updated_at=?, integrity_error_reason=?
         WHERE id=?`,
        [
          spec.stage,
          Number(spec.is_backlogged),
          spec.project_id,
          spec.machine_id,
          spec.worker_type,
          spec.done_at ?? null,
          spec.updated_at,
          spec.updated_at,
          spec.integrity_error?.reason ?? null,
          ticket.id,
        ],
      );
      tx.run("INSERT OR REPLACE INTO navigation_records VALUES ('ticket',?,?)", [
        ticket.id,
        JSON.stringify({
          title: spec.name,
          worker_type: spec.worker_type,
          stage: spec.stage,
          manager_kind: 'manager',
          manager_id: spec.manager_id,
          project_id: spec.project_id,
          machine_id: spec.machine_id,
          ceiling_holder: owner,
          ticket_status: spec.ticket_status,
          is_backlogged: spec.is_backlogged,
          terminal: spec.stage === 'done',
          blocked: spec.blocked,
          stage_ownership: 'worker',
          created_at: spec.updated_at,
          updated_at: spec.updated_at,
          ...(spec.integrity_error ? { integrity_error: spec.integrity_error } : {}),
        }),
      ]);
    });
  }

  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(database),
  });
  for (const routes of [tickets, managers, versions])
    registerArea(app, { prefix: '/api', routes }, { database, config, clock: buildClock(config) });
  await app.ready();
  const get = async (path: string) => (await app.inject(`/api${path}`)).json();
  return { app, database, mgrA, mgrB, machineA: machineA!, machineB: machineB!, ids, get };
}

test('apply_work_attention skips navigation_records for settled tickets while preserving exact manager ticket_needs', async () => {
  const f = await setup();
  try {
    const summary = await f.get('/managers?detail=summary');
    const a = summary.managers.find((m: { id: string }) => m.id === f.mgrA);
    const b = summary.managers.find((m: { id: string }) => m.id === f.mgrB);

    expect(a.ticket_needs).toEqual({
      errored: 1,
      working: 1,
      ready: 1,
      blocked: 1,
      backlog: 2,
      done: 2,
    });
    expect(b.ticket_needs).toEqual({ done: 1 });

    const fullA = await f.get(`/managers?detail=full&id=${f.mgrA}`);
    expect(fullA.ticket_needs).toEqual(a.ticket_needs);

    const fullB = await f.get(`/managers?detail=full&id=${f.mgrB}`);
    expect(fullB.ticket_needs).toEqual(b.ticket_needs);

    // Verify navigation_records is never queried for settled (done/backlogged) child tickets
    const queriedNavIds: string[] = [];
    f.database.read((sql) => {
      const spy: ReadSql = {
        get: (query, params) => sql.get(query, params),
        all: (query, params) => {
          if (query.includes('FROM navigation_records')) {
            const param = Array.isArray(params) ? params[0] : undefined;
            if (typeof param === 'string') queriedNavIds.push(...(JSON.parse(param) as string[]));
          }
          return sql.all(query, params);
        },
      };
      apply_work_attention(spy, [], [{ id: f.mgrA }, { id: f.mgrB }]);
    });

    expect(queriedNavIds.sort()).toEqual(
      [
        f.ids.live_coding_vylo_mac,
        f.ids.live_coding_vylo_other_blocked,
        f.ids.live_research_other_mac,
        f.ids.broken_done_unknown_type_vylo_mac,
      ].sort(),
    );
  } finally {
    await f.app.close();
  }
});

test('list_ticket_summaries preserves exact results and not_shown counts across indexed and unindexed filters', async () => {
  const f = await setup();
  try {
    const read = (qs: string) => f.get(`/tickets?detail=summary&limit=100&${qs}`);

    // project_id filter with scope=live
    const vyloLive = await read('scope=live&project_id=project_vylo');
    expect(vyloLive.tickets.map((t: { title: string }) => t.title).sort()).toEqual([
      'broken_done_unknown_type_vylo_mac',
      'live_coding_vylo_mac',
      'live_coding_vylo_other_blocked',
    ]);
    expect(vyloLive.page.not_shown).toEqual({ backlog: 1, done: 2 });

    // machine_id filter with scope=live
    const macLive = await read(`scope=live&machine_id=${encodeURIComponent(f.machineA)}`);
    expect(macLive.tickets.map((t: { title: string }) => t.title).sort()).toEqual([
      'broken_done_unknown_type_vylo_mac',
      'live_coding_vylo_mac',
      'live_research_other_mac',
    ]);
    expect(macLive.page.not_shown).toEqual({ backlog: 1, done: 2 });

    // worker_type filter with scope=live (broken ticket still surfaces for repair, not_shown counts matching type)
    const codingLive = await read('scope=live&worker_type=coding');
    expect(codingLive.tickets.map((t: { title: string }) => t.title).sort()).toEqual([
      'broken_done_unknown_type_vylo_mac',
      'live_coding_vylo_mac',
      'live_coding_vylo_other_blocked',
    ]);
    expect(codingLive.page.not_shown).toEqual({ backlog: 1, done: 2 });

    // multiple worker_types filter
    const bothTypesLive = await read('scope=live&worker_type=coding&worker_type=research');
    expect(bothTypesLive.tickets).toHaveLength(4);
    expect(bothTypesLive.page.not_shown).toEqual({ backlog: 2, done: 3 });

    // combined project_id + machine_id + worker_type + scope=live
    const combinedLive = await read(
      `scope=live&project_id=project_vylo&machine_id=${encodeURIComponent(f.machineA)}&worker_type=coding`,
    );
    expect(combinedLive.tickets.map((t: { title: string }) => t.title).sort()).toEqual([
      'broken_done_unknown_type_vylo_mac',
      'live_coding_vylo_mac',
    ]);
    expect(combinedLive.page.not_shown).toEqual({ backlog: 1, done: 1 });

    // scope=done, scope=backlog, scope=all with project_id
    const vyloDone = await read('scope=done&project_id=project_vylo');
    expect(vyloDone.tickets.map((t: { title: string }) => t.title).sort()).toEqual([
      'done_and_backlogged_research_vylo_other',
      'done_coding_vylo_mac',
    ]);
    const vyloBacklog = await read('scope=backlog&project_id=project_vylo');
    expect(vyloBacklog.tickets.map((t: { title: string }) => t.title)).toEqual([
      'backlog_coding_vylo_mac',
    ]);
    const vyloAll = await read('scope=all&project_id=project_vylo');
    expect(vyloAll.tickets).toHaveLength(6);

    // unblocked + stage + exclude_stage + search combinations
    const vyloUnblocked = await read('scope=live&project_id=project_vylo&unblocked=true');
    expect(vyloUnblocked.tickets.map((t: { title: string }) => t.title).sort()).toEqual([
      'broken_done_unknown_type_vylo_mac',
      'live_coding_vylo_mac',
    ]);
    expect(vyloUnblocked.page.not_shown).toEqual({ backlog: 1, done: 2 });

    const stageFiltered = await read('scope=live&project_id=project_vylo&stage=needs_brief');
    expect(stageFiltered.tickets.map((t: { title: string }) => t.title).sort()).toEqual([
      'broken_done_unknown_type_vylo_mac',
      'live_coding_vylo_mac',
      'live_coding_vylo_other_blocked',
    ]);
    expect(stageFiltered.page.not_shown).toEqual({ backlog: 1, done: 0 });

    const excludeStage = await read('scope=live&project_id=project_vylo&exclude_stage=needs_brief');
    expect(excludeStage.tickets.map((t: { title: string }) => t.title)).toEqual([
      'broken_done_unknown_type_vylo_mac',
    ]);
    expect(excludeStage.page.not_shown).toEqual({ backlog: 0, done: 2 });

    const searched = await read('scope=live&project_id=project_vylo&search=live_coding_vylo_mac');
    expect(searched.tickets.map((t: { title: string }) => t.title)).toEqual([
      'live_coding_vylo_mac',
    ]);
    expect(searched.page.not_shown).toEqual({ backlog: 0, done: 0 });
  } finally {
    await f.app.close();
  }
});

test('ChiefResources tracks /api/skills via resource_source_versions and keeps /api/workers and /api/starting-files sound', async () => {
  const f = await setup();
  try {
    const chief = new ChiefResources();
    const rev = (key: string) =>
      f.database.read((sql) => chief.capture(sql, {} as FastifyRequest, key)?.revision ?? null);

    const skillsBefore = rev('/api/skills');
    const workersBefore = rev('/api/workers');
    const startingBefore = rev('/api/starting-files');

    expect(skillsBefore).toMatch(/^skills:\d+:\d+$/);
    expect(workersBefore).toBeTruthy();
    expect(startingBefore).toBeTruthy();

    // Unrelated DB write must not change /api/skills, /api/workers, or /api/starting-files revisions
    create(f.database, { title: 'unrelated ticket', manager_id: f.mgrA });
    expect(rev('/api/skills')).toBe(skillsBefore);
    expect(rev('/api/workers')).toBe(workersBefore);
    expect(rev('/api/starting-files')).toBe(startingBefore);

    // Skill insert, update, and delete each advance /api/skills revision
    f.database.write((tx) =>
      tx.run('INSERT INTO managed_skills (skill_name, source_text, updated_at) VALUES (?, ?, ?)', [
        'custom-perf-skill',
        '---\nname: custom-perf-skill\ndescription: test\n---\nbody v1\n',
        100,
      ]),
    );
    const skillsAfterInsert = rev('/api/skills');
    expect(skillsAfterInsert).not.toBe(skillsBefore);

    f.database.write((tx) =>
      tx.run('UPDATE managed_skills SET source_text=?, updated_at=? WHERE skill_name=?', [
        '---\nname: custom-perf-skill\ndescription: test\n---\nbody v2\n',
        200,
        'custom-perf-skill',
      ]),
    );
    const skillsAfterUpdate = rev('/api/skills');
    expect(skillsAfterUpdate).not.toBe(skillsAfterInsert);

    f.database.write((tx) =>
      tx.run('DELETE FROM managed_skills WHERE skill_name=?', ['custom-perf-skill']),
    );
    const skillsAfterDelete = rev('/api/skills');
    expect(skillsAfterDelete).not.toBe(skillsAfterUpdate);

    // Starting file update advances /api/starting-files revision
    f.database.write((tx) =>
      write_starting_file(
        tx,
        { file_set: 'worker-type:coding', path: 'note.md', read_when: 'always', text: 'hello' },
        300,
      ),
    );
    expect(rev('/api/starting-files')).not.toBe(startingBefore);
  } finally {
    await f.app.close();
  }
});
