import { agent_accounts_upgrade } from '../../../../agent_accounts/testing/upgrade.ts';
import { account_readings_upgrade } from '../../../../conversation/account_readings/upgrade.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CredentialMetadata, CredentialSecret } from '../../../../connections/keys/index.ts';
import { application_schema_seed } from '../../../../core/database/admission.ts';
import type { ReadSql, TransactionSql } from '../../../../core/database/contracts.ts';
import {
  SCHEMA_STEPS,
  select_schema_steps,
} from '../../../../core/database/schema_steps/contracts.ts';
import { BUILT_IN_MANIFESTS } from '../../../../drivers/built_in_manifests.ts';
import { read_dangerous_mode } from '../../../../dangerous_mode/data.ts';
import { HOME_MACHINE_ID } from '../../../../execution_identity.ts';
import { read_work_activity } from '../../../../measure_sources/work_activity.ts';
import { read_resume_attempt } from '../../../../tickets/data/step_attempts.ts';
import { agent_request_digest } from '../../../../message_delivery/data/agent_receipts.ts';

/** Values that an earlier server encrypted with an invented key. */
export const old_saved_keys = JSON.parse(
  readFileSync(
    new URL('../../../../connections/keys/fixtures/python-cipher.json', import.meta.url),
    'utf8',
  ),
) as {
  key_hex: string;
  credentials: Array<{
    metadata: CredentialMetadata;
    version: number;
    associated_data_hex: string;
    nonce_hex: string;
    ciphertext_hex: string;
    secret: CredentialSecret;
  }>;
};

// Every new step supplies a starting state and a result to compare after the installer runs.
// Keep the checks after publication so older homes still exercise them.
type UpgradeAssertion = (tx: TransactionSql) => {
  read: (sql: ReadSql) => unknown;
  expected: unknown;
};

const assertions: Record<string, UpgradeAssertion> = {
  ts_20261221_ticket_sources(tx) {
    const manager = tx.get<{ id: string }>('SELECT id FROM managers')!;
    tx.run(
      `INSERT INTO measure_sources(id,name,project_id,account,responsible_kind,responsible_manager_id,
      responsibility_revision,source_revision,created_at,updated_at)
      VALUES('plants','Plants','p','account','manager',?,3,5,1,1)`,
      [manager.id],
    );
    return {
      read: (sql) =>
        sql.get(`SELECT responsible_manager_id, responsible_ticket_id, responsibility_revision, source_revision
        FROM measure_sources WHERE id='plants'`),
      expected: {
        responsible_manager_id: 'm_garden',
        responsible_ticket_id: null,
        responsibility_revision: 3,
        source_revision: 5,
      },
    };
  },
  ts_20261222_work_turn_dates(tx) {
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
      identity_environment_variables,created_at) VALUES('c','codex','garden','full',1,'[["PLAN_ACTOR","chief"]]',1)`);
    tx.run(`INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at)
      VALUES('c',1,'agent_turn_started','{}',2)`);
    return {
      read: (sql) =>
        read_work_activity(sql, { start: 0, end: 86400, now: 20 }).days[0].projects.find(
          (p) => p.project_id === null,
        )?.agent_runs,
      expected: 1,
    };
  },
  ts_20261223_dangerous_mode(tx) {
    assert.equal(tx.get("SELECT 1 FROM sqlite_schema WHERE name='dangerous_mode'"), undefined);
    // A later step replaces the table, so its result covers this one.
    return { read: () => null, expected: null };
  },
  ts_20261224_simulator_keys(tx) {
    tx.run(
      "INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES('lease',7,?)",
      [HOME_MACHINE_ID],
    );
    return {
      read: (sql) =>
        sql.get(
          "SELECT simulator_public_key FROM executor_incarnations WHERE executor_incarnation='lease'",
        ),
      expected: { simulator_public_key: null },
    };
  },
  ts_20261227_project_colour(tx) {
    tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('orchid','Orchid',2,2)");
    return {
      read: (sql) =>
        sql.all("SELECT id,name FROM projects WHERE id IN ('p','orchid') ORDER BY created_at"),
      expected: [
        { id: 'p', name: 'Garden' },
        { id: 'orchid', name: 'Orchid' },
      ],
    };
  },
  ts_20261231_ticket_finish(tx) {
    // Includes homes that run both date steps in the same installer transaction.
    const dated = tx.get("SELECT 1 FROM pragma_table_info('tickets') WHERE name='done_at'");
    tx.run(`INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json)
      SELECT key,key,'codex',iif(key='bud','needs_brief','done'),'none','{}',1,30,
      '{"stages":[{"id":"last","gating_field":"report"},{"id":"done"}]}'
      FROM json_each('{"bud":0,"oak":0,"ash":0,"elm":0,"ivy":0,"pine":0,"reed":0}')`);
    if (dated) {
      tx.run("UPDATE tickets SET done_at=30 WHERE id IN ('oak','ash','elm','ivy','pine')");
      tx.run("UPDATE tickets SET done_at=12 WHERE id='reed'");
      tx.run("UPDATE tickets SET updated_at=40 WHERE id IN ('oak','ash')");
      tx.run(`INSERT INTO api_operations(ticket_id,operation_id,actor_kind,actor_id,command_json,receipt_json,created_at)
        VALUES('ash','finish','owner','owner','{}','{"outcome":"applied","transition":{"stage":"done"}}',10)`);
    }
    tx.run(`INSERT OR REPLACE INTO ticket_workspace_lifecycle(ticket_id,ended_at,deleted) VALUES
      ('bud',NULL,0),('oak',18,0),('ash',23,0),('elm',22,0),('ivy',45,0),('pine',27,0),('reed',25,0),('gone',16,1)`);
    tx.run(`INSERT INTO attention_approval_events(ticket_id,field,actor_kind,actor_id,method,occurred_at,destination_json)
      VALUES('ash','report','owner','owner','explicit_accept',9,'{}')`);
    const notices = tx.get(
      "SELECT 1 FROM sqlite_schema WHERE name='needs' AND sql LIKE '%completion_notice%'",
    );
    const attempts = tx.get("SELECT 1 FROM sqlite_schema WHERE name='ticket_step_attempts'");
    if (notices)
      tx.run(`INSERT INTO needs(need_key,kind,ticket_id,recipient_kind,recipient_id,state,created_at,updated_at)
      VALUES('completion_notice:elm','completion_notice','elm','chief','chief','done',10,20)`);
    tx.run(
      `UPDATE tickets SET field_approvals='{"report":{"method":"auto_accept"}}' WHERE id='pine'`,
    );
    if (attempts)
      tx.run(`INSERT INTO ticket_step_attempts(ticket_id,stage,state,opened_at,updated_at)
      VALUES('pine','last','closed',5,11),('oak','last','closed',5,8)`);
    return {
      read: (sql) => ({
        times: sql.all(
          "SELECT id,done_at FROM tickets WHERE id IN ('bud','oak','ash','elm','ivy','pine','reed') ORDER BY id",
        ),
        deleted: sql.all('SELECT ticket_id FROM ticket_workspace_deletions'),
        obsolete: sql.all(
          "SELECT name FROM sqlite_schema WHERE name IN ('ticket_workspace_lifecycle','ticket_workspace_turn_ended','ticket_workspace_background_ended')",
        ),
      }),
      expected: {
        times: [
          { id: 'ash', done_at: dated ? 10 : 9 },
          { id: 'bud', done_at: null },
          { id: 'elm', done_at: notices ? 10 : 22 },
          { id: 'ivy', done_at: 30 },
          { id: 'oak', done_at: 18 },
          { id: 'pine', done_at: attempts ? 11 : 27 },
          { id: 'reed', done_at: dated ? 12 : 25 },
        ],
        deleted: [{ ticket_id: 'gone' }],
        obsolete: [],
      },
    };
  },
  ts_20261230_ticket_done_at(tx) {
    tx.run(`INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json)
      VALUES ('rose','Rose','codex','done','none','{}',1,12,'{"stages":[{"gating_field":"report"},{"id":"done"}]}'),
             ('lily','Lily','codex','done','none','{}',2,13,'{"stages":[{"gating_field":"report"},{"id":"done"}]}'),
             ('fern','Fern','codex','needs_brief','none','{}',2,14,'{}')`);
    tx.run(`INSERT INTO attention_approval_events(ticket_id,field,actor_kind,actor_id,method,occurred_at,destination_json)
      VALUES ('rose','report','owner','owner','explicit_accept',9,'{}'),
             ('lily','brief','owner','owner','explicit_accept',5,'{}')`);
    return {
      read: (sql) =>
        sql.all(
          "SELECT title,stage,updated_at,done_at FROM tickets WHERE id IN ('rose','fern','lily') ORDER BY id",
        ),
      expected: [
        { title: 'Fern', stage: 'needs_brief', updated_at: 14, done_at: null },
        { title: 'Lily', stage: 'done', updated_at: 13, done_at: 13 },
        { title: 'Rose', stage: 'done', updated_at: 12, done_at: 9 },
      ],
    };
  },
  ts_20261229_manager_colour(tx) {
    // All pending steps share one before-image. Old homes predate the override column.
    const overrides = tx.get(
      "SELECT 1 FROM pragma_table_info('projects') WHERE name='colour_override'",
    );
    if (overrides) tx.run("UPDATE projects SET colour_override=16 WHERE id='p'");
    tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('z','Zinnia',3,3)");
    tx.run("UPDATE managers SET project_id='z' WHERE title='birch'");
    const defaults = tx.all<{ title: string; project_id: string }>(
      'SELECT title,project_id FROM managers ORDER BY title',
    );
    const order = tx.all<{ id: string }>('SELECT id FROM projects ORDER BY created_at,id');
    return {
      read: (sql) => ({
        managers: sql.all(
          "SELECT title,project_id,colour_default,colour FROM managers WHERE id<>'chief' ORDER BY title",
        ),
        override: sql.get(
          "SELECT 1 FROM pragma_table_info('projects') WHERE name='colour_override'",
        ),
        chief: sql.get("SELECT 1 FROM managers WHERE id='chief' AND colour IS NOT NULL"),
      }),
      expected: {
        managers: defaults.map((row) => ({
          ...row,
          colour_default:
            'colour-' +
            (overrides && row.project_id === 'p'
              ? 3
              : order.findIndex((p) => p.id === row.project_id) + 1),
          colour: null,
        })),
        override: undefined,
        chief: undefined,
      },
    };
  },
  ts_20261228_manager_avatar(tx) {
    // Garden (created at 1) is already here. Birch and Meadow tie on time, so ID order decides.
    const prefix = tx.get("SELECT 1 FROM sqlite_schema WHERE name='manager_id_replacements'")
      ? 'm_'
      : 'si_';
    for (const [name, created_at] of [
      ['orchard', 3],
      ['meadow', 2],
      ['birch', 2],
    ] as const)
      tx.run(
        `INSERT INTO managers(id,title,project_id,manager_backend,manager_model,created_at,updated_at)
        VALUES(?,?,'p','codex','model',?,?)`,
        [prefix + name, name, created_at, created_at],
      );
    const manager = (id: string, character: string, eyes: string) => ({
      id,
      avatar_default_character: character,
      avatar_default_eyes: eyes,
      avatar_character: null,
      avatar_eyes: null,
    });
    return {
      read: (sql) => ({
        managers: sql.all(
          `SELECT id,avatar_default_character,avatar_default_eyes,avatar_character,avatar_eyes
          FROM managers WHERE id<>'chief' ORDER BY created_at,id`,
        ),
        chief_choices: sql.get(
          "SELECT count(*) AS n FROM managers WHERE id='chief' AND (avatar_character IS NOT NULL OR avatar_eyes IS NOT NULL)",
        ),
      }),
      // The Chief's centurion and deadpan count as used, so no Manager starts with them.
      expected: {
        managers: [
          manager('m_garden', 'wizard', 'round'),
          manager('m_birch', 'toadstool', 'stern'),
          manager('m_meadow', 'racer', 'worried'),
          manager('m_orchard', 'diver', 'pips'),
        ],
        chief_choices: { n: 0 },
      },
    };
  },
  ts_20261226_conversation_facts(tx) {
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,created_at)
      VALUES('seedling','codex','garden','full',1,1)`);
    tx.run(
      `INSERT INTO conversation_events VALUES('seedling',1,'agent_turn_started','{"reason":"Grow"}',7)`,
    );
    return {
      read: (sql) => ({
        event: sql.get(
          "SELECT sequence,kind,payload FROM conversation_events WHERE conversation_id='seedling'",
        ),
        state: sql.all('SELECT * FROM conversation_fact_state'),
        turns: sql.all('SELECT * FROM conversation_fact_turns'),
        items: sql.all('SELECT * FROM conversation_fact_items'),
      }),
      expected: {
        event: { sequence: 1, kind: 'agent_turn_started', payload: '{"reason":"Grow"}' },
        state: [],
        turns: [],
        items: [],
      },
    };
  },
  ts_20261225_conversation_events(tx) {
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,owner_read_through_sequence,created_at)
      VALUES('orchard','codex','garden','full',3,2,1)`);
    // Homes before ts_0013 acquired an empty receipt table during the upgrade.
    const has_receipts = tx.get("SELECT 1 FROM sqlite_schema WHERE name='owner_send_receipts'");
    if (has_receipts)
      tx.run(
        "INSERT INTO owner_send_receipts(owner_kind,owner_id,message_id,body_digest,conversation_id,response) VALUES('chief','chief','water','digest','orchard','{\"conversation_id\":\"orchard\",\"fate\":\"started\"}')",
      );
    const payload = JSON.stringify({ tool_call_id: 'water', title: 'Water', tool_kind: 'execute' });
    tx.run("INSERT INTO conversation_events VALUES('orchard',3,'tool_call_started',?,5)", [
      payload,
    ]);
    tx.run("INSERT INTO conversation_expired_ranges VALUES('orchard',1,2,3,4,2)");
    tx.run(
      "INSERT INTO conversation_view_state(conversation_id,projection_version) VALUES('orchard',5)",
    );
    return {
      read: (sql) => ({
        receipt: sql.get(
          "SELECT message_id,request_digest,outcome FROM messages WHERE conversation_id='orchard'",
        ),
        views: sql.all("SELECT name FROM sqlite_schema WHERE name GLOB 'conversation_view_*'"),
        event: sql.get(
          "SELECT sequence,kind,payload,conversation_events.created_at,latest_sequence,owner_read_through_sequence FROM conversation_events JOIN conversations USING(conversation_id) WHERE conversation_id='orchard'",
        ),
        expired: sql.get(
          "SELECT first_sequence,last_sequence FROM conversation_expired_ranges WHERE conversation_id='orchard'",
        ),
      }),
      expected: {
        receipt: has_receipts
          ? { message_id: 'water', request_digest: 'digest', outcome: '{"fate":"started"}' }
          : undefined,
        views: [],
        event: {
          sequence: 3,
          kind: 'tool_call_started',
          payload,
          created_at: 5,
          latest_sequence: 3,
          owner_read_through_sequence: 2,
        },
        expired: { first_sequence: 1, last_sequence: 2 },
      },
    };
  },
  ts_20270102_stage_reviewers(tx) {
    const revision = tx.get("SELECT 1 FROM pragma_table_info('tickets') WHERE name='proposal_id'")
      ? 'proposal_id'
      : 'pending_proposal_revision';
    const workflow = JSON.stringify({ stages: ['a', 'b', 'c', 'd', 'done'].map((id) => ({ id })) });
    const reviewer = { kind: 'chief', id: 'chief' };
    for (const [id, stage, ceiling, proposal] of [
      ['plan1', 'b', 'c', null],
      ['plan2', 'b', 'done', null],
      ['plan3', 'c', 'a', '{"field":"c"}'],
      ['plan4', 'done', 'done', null],
      ['plan5', 'b', 'd', '{"field":"b"}'],
    ] as const) {
      tx.run(
        `INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,ceiling_holder,${revision},pending_proposal)
        VALUES (?,?,'codex',?,?,'{}',1,12,?,?,7,?)`,
        [id, id, stage, ceiling, workflow, JSON.stringify(reviewer), proposal],
      );
    }
    return {
      read: (sql) =>
        sql
          .all<{
            stage_reviewers: string;
            ceiling: string;
            proposal_id: number;
            pending_proposal: string | null;
          }>(
            "SELECT stage_reviewers,ceiling,proposal_id,pending_proposal FROM tickets WHERE id IN ('plan1','plan2','plan3','plan4','plan5') ORDER BY id",
          )
          .map((r) => [
            JSON.parse(r.stage_reviewers),
            r.ceiling,
            r.proposal_id,
            r.pending_proposal,
          ]),
      expected: [
        [{ b: null, c: reviewer, d: reviewer }, 'c', 7, null],
        [{ b: null, c: null, d: null }, 'done', 7, null],
        [{ c: reviewer, d: reviewer }, 'c', 7, '{"field":"c"}'],
        [{}, 'done', 7, null],
        [{ b: reviewer, c: null, d: reviewer }, 'b', 7, '{"field":"b"}'],
      ],
    };
  },
  ts_20270101_chief_label(tx) {
    tx.run(`INSERT INTO chief_settings(employee_id,label,employee_backend,employee_launch_model)
      VALUES('chief_of_staff','Chief of Staff','codex','m')
      ON CONFLICT(employee_id) DO UPDATE SET label=excluded.label`);
    return {
      read: (sql) => sql.get("SELECT title FROM managers WHERE id='chief'"),
      expected: { title: 'The Boss' },
    };
  },
  ts_20270103_device_records(tx) {
    // An existing app keeps its row, is added at its last use, and is not removed.
    // A release from before the table records no app.
    const identity_json = '{"kind":"ios","device_id":"fern-phone","version":"9"}';
    const has_table = !!tx.get("SELECT 1 FROM sqlite_schema WHERE name='client_versions'");
    if (has_table)
      tx.run(
        `INSERT INTO client_versions(kind,device_id,identity_json,last_seen_at)
        VALUES('ios','fern-phone',?,50)`,
        [identity_json],
      );
    return {
      read: (sql) =>
        sql.all(
          "SELECT kind,device_id,identity_json,first_seen_at,last_seen_at,removed_at FROM client_versions WHERE device_id='fern-phone'",
        ),
      expected: has_table
        ? [
            {
              kind: 'ios',
              device_id: 'fern-phone',
              identity_json,
              first_seen_at: 50,
              last_seen_at: 50,
              removed_at: null,
            },
          ]
        : [],
    };
  },
  ts_20270108_manager_schedules(tx) {
    if (tx.get("SELECT 1 FROM sqlite_schema WHERE name='needs'"))
      tx.run(
        "INSERT INTO needs(need_key,kind,recipient_kind,recipient_id,summary,state,submission_id,created_at,updated_at) VALUES('fern-pending','review_notice','chief','chief','Fern','in_flight','fern-offer',10,11)",
      );
    const present = !!tx.get("SELECT 1 FROM sqlite_schema WHERE name='needs'");
    return {
      read: (sql) => ({
        schedules: sql.all('SELECT id FROM manager_schedules'),
        notices: sql.all(
          "SELECT summary,state,submission_id FROM needs WHERE need_key='fern-pending'",
        ),
      }),
      expected: {
        schedules: [],
        notices: present
          ? [{ summary: 'Fern', state: 'in_flight', submission_id: 'fern-offer' }]
          : [],
      },
    };
  },
  ts_20270113_manager_packages(tx) {
    // An older step can rename Manager IDs, so the titles are compared.
    const before = tx.all('SELECT title FROM managers ORDER BY title');
    const present = !!tx.get("SELECT 1 FROM sqlite_schema WHERE name='needs'");
    if (present)
      tx.run(
        "INSERT INTO needs(need_key,kind,recipient_kind,recipient_id,summary,state,submission_id,not_before,created_at,updated_at) VALUES('moss-pending','review_notice','chief','chief','Moss','in_flight','moss-offer',12,10,11)",
      );
    return {
      read: (sql) => ({
        managers: sql.all("SELECT title FROM managers WHERE id<>'chief' ORDER BY title"),
        packages: sql.all('SELECT manager_id FROM manager_packages'),
        notices: sql.all(
          "SELECT summary,state,submission_id,not_before FROM needs WHERE need_key='moss-pending'",
        ),
      }),
      expected: {
        managers: before,
        packages: [],
        notices: present
          ? [{ summary: 'Moss', state: 'in_flight', submission_id: 'moss-offer', not_before: 12 }]
          : [],
      },
    };
  },
  ts_20270109_ticket_list_index(tx) {
    // The index is new and every Ticket survives. A list reads the index and never the Ticket row.
    tx.run(`INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json)
      SELECT key,key,'codex',value,'none','{}',1,30,
      '{"stages":[{"id":"last","gating_field":"report"},{"id":"done"}]}'
      FROM json_each('{"larch":"needs_brief","sorrel":"done"}')`);
    return {
      read: (sql) => ({
        tickets: sql.all(
          "SELECT id,title,stage,updated_at FROM tickets WHERE id IN ('larch','sorrel') ORDER BY id",
        ),
        plan: sql
          .all<{ detail: string }>(
            'EXPLAIN QUERY PLAN SELECT id,stage,is_backlogged,integrity_error_reason FROM tickets WHERE manager_id=? ORDER BY done_at,created_at',
            ['fern'],
          )
          .map((row) => row.detail)[0],
      }),
      expected: {
        tickets: [
          { id: 'larch', title: 'larch', stage: 'needs_brief', updated_at: 30 },
          { id: 'sorrel', title: 'sorrel', stage: 'done', updated_at: 30 },
        ],
        plan: 'SEARCH tickets USING COVERING INDEX idx_tickets_list (manager_id=?)',
      },
    };
  },
  ts_20270114_ticket_text_search(tx) {
    // Every older Ticket survives, and a search finds its text in the column that holds
    // it. A field name is not text of the Ticket.
    tx.run(`INSERT INTO tickets (id,title,recap,field_values,pending_proposal,employee_backend,stage,ceiling,created_at,updated_at,workflow_json)
      SELECT value->>0,value->>1,value->>2,value->>3,value->>4,'codex','needs_brief','none',1,30,
      '{"stages":[{"id":"last","gating_field":"report"},{"id":"done"}]}'
      FROM json_each(json_array(
        json_array('yarrow','Quince tree','Quill','{"brief":"Quarry\\nwall","plan":"Quiver"}','{"body":"Quartz"}'),
        json_array('bracken','Quoin','','{}',NULL)))`);
    return {
      read: (sql) => ({
        tickets: sql.all(
          "SELECT id,title,recap,field_values,pending_proposal FROM tickets WHERE id IN ('yarrow','bracken') ORDER BY id",
        ),
        found: sql
          .all<{ entry: string }>(
            `SELECT (SELECT group_concat(d.ticket_id||(s.rowid%4)) FROM ticket_search s
              JOIN ticket_search_documents d ON d.id=s.rowid/4 WHERE s.body MATCH '"'||value||'"') AS entry
             FROM json_each('["uince","QUILL","arry","quiver","quartz","quoin","brief"]')`,
          )
          .map((row) => row.entry),
      }),
      expected: {
        tickets: [
          {
            id: 'bracken',
            title: 'Quoin',
            recap: '',
            field_values: '{}',
            pending_proposal: null,
          },
          {
            id: 'yarrow',
            title: 'Quince tree',
            recap: 'Quill',
            field_values: '{"brief":"Quarry\\nwall","plan":"Quiver"}',
            pending_proposal: '{"body":"Quartz"}',
          },
        ],
        found: ['yarrow0', 'yarrow1', 'yarrow2', 'yarrow2', 'yarrow3', 'bracken0', null],
      },
    };
  },
  ts_20270111_structured_proposals(tx) {
    // Settled text and a waiting proposal stay in the Ticket. No Ticket gets a filed text.
    const workflow = JSON.stringify({ stages: ['a', 'b', 'done'].map((id) => ({ id })) });
    const settled = '{"a":"Plant ferns"}';
    const waiting = '{"field":"b","body":"Water them"}';
    tx.run(
      `INSERT INTO tickets(id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,
        workflow_json,ceiling_holder,pending_proposal)
      VALUES('parts','Ferns','codex','b','b',?,1,12,?,'{"kind":"chief","id":"chief"}',?)`,
      [settled, workflow, waiting],
    );
    return {
      read: (sql) => ({
        ticket: sql.get(
          "SELECT stage,field_values,pending_proposal,updated_at FROM tickets WHERE id='parts'",
        ),
        filed: [
          'ticket_filed_texts',
          'ticket_filed_html',
          'ticket_filed_files',
          'stage_designs',
        ].map((table) => sql.all(`SELECT * FROM ${table}`)),
      }),
      expected: {
        ticket: { stage: 'b', field_values: settled, pending_proposal: waiting, updated_at: 12 },
        filed: [[], [], [], []],
      },
    };
  },
  ts_20270120_ticket_files_await_machine(tx) {
    // A Ticket from before the update keeps its machine, which already holds its files.
    tx.run(`INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,machine_id)
      VALUES ('alder','Alder','codex','needs_brief','none','{}',1,30,
      '{"stages":[{"id":"needs_brief","gating_field":"brief"},{"id":"done"}]}','${HOME_MACHINE_ID}')`);
    return {
      read: (sql) =>
        sql.get(
          "SELECT title,machine_id,updated_at,files_await_machine,move_id,move_note FROM tickets WHERE id='alder'",
        ),
      expected: {
        title: 'Alder',
        machine_id: HOME_MACHINE_ID,
        updated_at: 30,
        files_await_machine: 0,
        move_id: null,
        move_note: null,
      },
    };
  },
  ts_20270201_ticket_own_project(tx) {
    // The rows that go with a deleted Manager survive the new table, and each Ticket gets the
    // project of its Manager. The Ticket of The Boss keeps its own.
    const manager = tx.get<{ id: string }>("SELECT id FROM managers WHERE title='Garden'")!;
    const has = (table: string) => !!tx.get('SELECT 1 FROM sqlite_schema WHERE name=?', [table]);
    if (has('manager_schedules'))
      tx.run(
        "INSERT INTO manager_schedules(id,actor_kind,actor_id,name,timing,note,next_at) VALUES('water','manager',?,'Water','{}','Beds',90)",
        [manager.id],
      );
    if (has('manager_packages'))
      tx.run("INSERT INTO manager_packages(manager_id,added_package_id) VALUES(?,'seeds')", [
        manager.id,
      ]);
    for (const [id, manager_id, project_id] of [
      ['own_garden', manager.id, null],
      ['own_pond', null, 'p'],
    ])
      tx.run(
        `INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,manager_id,manager_kind,project_id)
        VALUES (?,?,'codex','needs_brief','none','{}',1,30,
        '{"stages":[{"id":"needs_brief","gating_field":"brief"},{"id":"done"}]}',?,?,?)`,
        [id, id, manager_id, manager_id ? 'manager' : 'chief', project_id],
      );
    return {
      read: (sql) => ({
        manager: sql.get("SELECT title FROM managers WHERE title='Garden'"),
        optional: sql.get(
          "SELECT \"notnull\" AS required FROM pragma_table_info('managers') WHERE name='project_id'",
        ),
        triggers: sql.get(
          "SELECT count(*) AS count FROM sqlite_schema WHERE type='trigger' AND tbl_name='managers'",
        ),
        schedules: sql.all('SELECT name,next_at FROM manager_schedules'),
        packages: sql.all('SELECT added_package_id FROM manager_packages'),
        tickets: sql.all(
          "SELECT id,project_id,updated_at FROM tickets WHERE id IN ('own_garden','own_pond') ORDER BY id",
        ),
      }),
      expected: {
        manager: { title: 'Garden' },
        optional: { required: 0 },
        triggers: { count: 8 },
        schedules: has('manager_schedules') ? [{ name: 'Water', next_at: 90 }] : [],
        packages: has('manager_packages') ? [{ added_package_id: 'seeds' }] : [],
        tickets: [
          { id: 'own_garden', project_id: 'p', updated_at: 30 },
          { id: 'own_pond', project_id: 'p', updated_at: 30 },
        ],
      },
    };
  },
  ts_20270202_homes_await_machine(tx) {
    // An agent from before the update has its home on its machine already.
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_m_fern','fern-chat')");
    return {
      read: (sql) =>
        sql.get(
          "SELECT conversation_id,awaited_home_json FROM agents WHERE agent_key='manager_m_fern'",
        ),
      expected: { conversation_id: 'fern-chat', awaited_home_json: null },
    };
  },
  ts_20270204_worker_type_names(tx) {
    // Only the old default labels change; edited names and existing Tickets stay untouched.
    const mk = (
      worker_type: string,
      label: string,
      stage_label: string,
      skill: string,
      guidance = '',
    ) =>
      JSON.stringify({
        worker_type,
        label,
        guidance,
        stages: [
          {
            id: 'needs_brief',
            label: 'Brief',
            gating_field: 'brief',
            is_terminal: false,
            ownership_mode: 'worker',
            instructions: '',
          },
          {
            id: 'needs_proposed_tickets',
            label: stage_label,
            gating_field: 'proposed_tickets',
            is_terminal: false,
            ownership_mode: 'worker',
            instructions: `Good ${stage_label}.`,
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
        fields: [
          { id: 'brief', label: 'Brief' },
          { id: 'proposed_tickets', label: stage_label },
        ],
        profile: {
          specialist_skill: skill,
          default_backend: 'codex',
          default_model: '',
          default_reasoning_effort: null,
          toolset_profile: 'default',
        },
      });
    tx.run(
      `INSERT INTO worker_types(worker_type,position,definition_json,updated_at) VALUES
        ('new_worker',90,?,0),('initiative_planning',91,?,0),('edited_plan',92,?,0)
       ON CONFLICT(worker_type) DO UPDATE SET definition_json=excluded.definition_json`,
      [
        mk('new_worker', 'New Worker', 'Drafting', 'panels-worker-new-worker'),
        mk(
          'initiative_planning',
          'Initiative Planning',
          'Proposed Tickets',
          'panels-worker-initiative-planning',
          'Flow: Proposed Tickets.',
        ),
        mk(
          'edited_plan',
          'Edited Plan',
          'Custom Stage',
          'panels-worker-edited-plan',
          'Flow: Proposed Tickets.',
        ),
      ],
    );
    tx.run(
      `INSERT INTO managed_skills(skill_name,source_text,updated_at) VALUES
        ('panels-worker-new-worker','---\nname: panels-worker-new-worker\ndescription: d\n---\n\n# New Worker\nStage: \`needs_brief\`. Owner: worker (display name Staff owned). Result: \`brief\`.\nUser note.\n',0),
        ('panels-worker-initiative-planning','---\nname: panels-worker-initiative-planning\ndescription: d\n---\n\nStage: \`needs_brief\`. Owner: worker (display name Staff owned). Result: \`brief\`.\nUser note about Proposed Tickets.\n',0),
        ('panels-worker-edited-plan','---\nname: panels-worker-edited-plan\ndescription: d\n---\n\nStage: \`needs_brief\`. Owner: worker (display name Staff owned). Result: \`brief\`.\nUser note about Proposed Tickets.\n',0)
       ON CONFLICT(skill_name) DO UPDATE SET source_text=excluded.source_text`,
    );
    return {
      read: (sql) => ({
        types: sql
          .all<{ worker_type: string; definition_json: string }>(
            "SELECT worker_type,definition_json FROM worker_types WHERE worker_type IN ('new_worker','initiative_planning','edited_plan') ORDER BY worker_type",
          )
          .map((row) => {
            const def = JSON.parse(row.definition_json);
            return {
              worker_type: row.worker_type,
              label: def.label,
              stage: def.stages[1].label,
              field: def.fields[1].label,
              guidance: def.guidance,
            };
          }),
        skills: sql.all(
          "SELECT skill_name,source_text FROM managed_skills WHERE skill_name IN ('panels-worker-new-worker','panels-worker-initiative-planning','panels-worker-edited-plan') ORDER BY skill_name",
        ),
      }),
      expected: {
        types: [
          {
            worker_type: 'edited_plan',
            label: 'Edited Plan',
            stage: 'Custom Stage',
            field: 'Custom Stage',
            guidance: 'Flow: Proposed Tickets.',
          },
          {
            worker_type: 'initiative_planning',
            label: 'Initiative Planning',
            stage: 'Proposed Workers',
            field: 'Proposed Workers',
            guidance: 'Flow: Proposed Workers.',
          },
          {
            worker_type: 'new_worker',
            label: 'New Worker type',
            stage: 'Drafting',
            field: 'Drafting',
            guidance: '',
          },
        ],
        skills: [
          {
            skill_name: 'panels-worker-edited-plan',
            source_text:
              '---\nname: panels-worker-edited-plan\ndescription: d\n---\n\nStage: `needs_brief`. Owner: worker (display name Worker owned). Result: `brief`.\nUser note about Proposed Tickets.\n',
          },
          {
            skill_name: 'panels-worker-initiative-planning',
            source_text:
              '---\nname: panels-worker-initiative-planning\ndescription: d\n---\n\nStage: `needs_brief`. Owner: worker (display name Worker owned). Result: `brief`.\nUser note about Proposed Workers.\n',
          },
          {
            skill_name: 'panels-worker-new-worker',
            source_text:
              '---\nname: panels-worker-new-worker\ndescription: d\n---\n\n# New Worker type\nStage: `needs_brief`. Owner: worker (display name Worker owned). Result: `brief`.\nUser note.\n',
          },
        ],
      },
    };
  },
  ts_20270203_ticket_known_stages(tx) {
    // A Worker from before the update keeps its conversation, and gets no note about its stages.
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
      identity_environment_variables,created_at) VALUES('rowan','codex','garden','full',0,'[]',1)`);
    tx.run(`INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,conversation_id)
      VALUES ('rowan','Rowan','codex','needs_brief','none','{}',1,30,
      '{"stages":[{"id":"needs_brief","gating_field":"brief"},{"id":"done"}]}','rowan')`);
    tx.run("INSERT INTO ticket_conversations(conversation_id,ticket_id) VALUES('rowan','rowan')");
    return {
      read: (sql) =>
        sql.get(
          "SELECT c.ticket_id,c.known_stages,t.conversation_id,t.workflow_json,t.updated_at FROM ticket_conversations c JOIN tickets t ON t.id=c.ticket_id WHERE c.conversation_id='rowan'",
        ),
      expected: {
        ticket_id: 'rowan',
        known_stages: null,
        conversation_id: 'rowan',
        workflow_json: '{"stages":[{"id":"needs_brief","gating_field":"brief"},{"id":"done"}]}',
        updated_at: 30,
      },
    };
  },
  ts_20270204_proposal_messages() {
    return {
      read: (sql) => sql.all('SELECT * FROM proposal_messages'),
      expected: [],
    };
  },
  ts_20270208_retire_paired(tx) {
    const workflow = (mode: string, type = false) =>
      JSON.stringify({
        ...(type && { profile: { specialist_skill: 'garden-post' } }),
        stages: [
          {
            id: 'needs_idea',
            gating_field: 'idea',
            ownership_mode: mode,
            instructions: 'Keep paired in this text.',
          },
          { id: 'needs_discussion', ownership_mode: 'user' },
          { id: 'needs_making', gating_field: 'making', ownership_mode: mode },
        ],
      });
    const old = workflow('paired');
    const updated = workflow('worker');
    const proposal = '{"field":"making","body":"First draft"}';
    tx.run(
      "INSERT INTO worker_types(worker_type,position,definition_json,updated_at) VALUES('garden_post',99,?,1)",
      [workflow('paired', true)],
    );
    const skill = (idea: string, making: string) =>
      `Stage: \`needs_idea\`. Owner: ${idea}. Result: \`idea\`.\nKeep these notes paired.\nStage: \`needs_making\`. Owner: ${making}. Result: \`making\`.\n`;
    tx.run(
      "INSERT INTO managed_skills(skill_name,source_text,updated_at) VALUES('garden-post',?,1)",
      [skill('paired (saved mode)', 'paired')],
    );
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
      identity_environment_variables,created_at) VALUES('garden_post','codex','garden','full',0,'[]',1)`);
    tx.run(
      `INSERT INTO tickets(id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,conversation_id,pending_proposal)
      VALUES ('draft','Draft','codex','needs_idea','needs_making','{}',1,2,?,'garden_post',NULL),
      ('review_post','Review','codex','needs_making','needs_making','{}',1,2,?,NULL,?)`,
      [old, old, proposal],
    );
    // Earlier releases create the first attempt during the upgrade.
    const attempt = tx.get("SELECT 1 FROM sqlite_schema WHERE name='ticket_step_attempts'")
      ? Number(
          tx.run(`INSERT INTO ticket_step_attempts(ticket_id,stage,state,opened_at,updated_at)
        VALUES('draft','needs_idea','active',1,2)`).lastInsertRowid,
        )
      : null;
    return {
      read: (sql) => {
        const attempts = sql.all<{ attempt_id: number }>(
          "SELECT attempt_id FROM ticket_step_attempts WHERE ticket_id='draft'",
        );
        return {
          type: sql.get("SELECT definition_json FROM worker_types WHERE worker_type='garden_post'"),
          skill: sql.get("SELECT source_text FROM managed_skills WHERE skill_name='garden-post'"),
          tickets: sql.all(
            "SELECT stage,ceiling,pending_proposal,workflow_json FROM tickets WHERE id IN ('draft','review_post') ORDER BY id",
          ),
          starts: attempts.length,
          resumes: read_resume_attempt(sql, attempt ?? attempts[0].attempt_id, 'garden_post')
            ?.stage,
        };
      },
      expected: {
        type: { definition_json: workflow('worker', true) },
        skill: {
          source_text: skill(
            'worker (display name Worker owned)',
            'worker (display name Worker owned)',
          ),
        },
        tickets: [
          {
            stage: 'needs_idea',
            ceiling: 'needs_making',
            pending_proposal: null,
            workflow_json: updated,
          },
          {
            stage: 'needs_making',
            ceiling: 'needs_making',
            pending_proposal: proposal,
            workflow_json: updated,
          },
        ],
        starts: 1,
        resumes: 'needs_idea',
      },
    };
  },
  ts_20270209_manager_black_and_white() {
    // Each Manager from before the update stays in colour.
    return {
      read: (sql) =>
        sql.get(
          'SELECT count(*) > 0 AS managers, max(black_and_white) AS black_and_white FROM managers',
        ),
      expected: { managers: 1, black_and_white: 0 },
    };
  },
  ts_20270211_agent_reviewers(tx) {
    // A notice that waits, and one that is on its way, go on after the update as they were.
    const columns =
      'need_key,kind,ticket_id,recipient_kind,recipient_id,summary,state,submission_id,not_before,created_at,updated_at,turn_stop_origin';
    const needs = [
      ['review_notice:t_fern:brief:chief:chief', 'chief', 'chief', 'open', null, 40],
      ['error_alert:t_fern:1:worker', 'ticket', 't_fern', 'in_flight', 'notice_fern', null],
    ].map(([key, kind, id, state, submission, wait]) => ({
      need_key: key,
      kind: String(key).split(':')[0],
      ticket_id: 't_fern',
      recipient_kind: kind,
      recipient_id: id,
      summary: 'Fern waits.',
      state,
      submission_id: submission,
      not_before: wait,
      created_at: 10,
      updated_at: 20,
      turn_stop_origin: null,
    }));
    // Other steps cover the notices of a release from before this shape.
    const has_shape = !!tx.get(
      "SELECT 1 FROM pragma_table_info('needs') WHERE name='turn_stop_origin'",
    );
    for (const need of has_shape ? needs : [])
      tx.run(
        `INSERT INTO needs(${columns}) VALUES(${columns.replace(/\w+/g, '?')})`,
        Object.values(need),
      );
    return {
      read: (sql) =>
        sql.all(`SELECT ${columns} FROM needs WHERE ticket_id='t_fern' ORDER BY rowid`),
      expected: has_shape ? needs : [],
    };
  },
  ts_20270212_page_html() {
    // No page from before the update shows HTML.
    return {
      read: (sql) => sql.get('SELECT count(*) AS html FROM manager_page_html'),
      expected: { html: 0 },
    };
  },
  ts_20270216_agent_accounts: agent_accounts_upgrade,
  ts_20270217_removal_notices() {
    // No account was removed before this release.
    return {
      read: (sql) => sql.get('SELECT count(*) AS notices FROM removal_notices'),
      expected: { notices: 0 },
    };
  },
  ts_20270215_account_readings: account_readings_upgrade,
  ts_20270215_review_final_page() {
    // Review shows its own final page until The Boss makes one.
    return {
      read: (sql) => sql.get('SELECT count(*) AS pages FROM review_final_page'),
      expected: { pages: 0 },
    };
  },
  ts_20270310_saved_accounts(tx) {
    if (!tx.get("SELECT 1 FROM sqlite_schema WHERE name='agent_accounts'"))
      return {
        read: (sql) =>
          sql.get('SELECT count(*) AS missing FROM tickets WHERE employee_account_id IS NULL'),
        expected: { missing: 0 },
      };
    tx.run(`INSERT INTO agent_accounts(account_id,backend_key,name,owner_kind,owner_id,is_default,created_at)
      VALUES ('garden','garden','Home','person','test',0,1),('other','garden','Work','person','test',1,2)`);
    tx.run(`INSERT INTO tickets(id,title,employee_backend,employee_account_id,stage,ceiling,field_values,created_at,updated_at,workflow_json)
      VALUES ('t_tree','Tree','garden',NULL,'done','none','{}',1,1,'{"stages":[{"id":"done"}]}'),
             ('t_bush','Bush','garden','garden','done','none','{}',1,1,'{"stages":[{"id":"done"}]}')`);
    tx.run(`INSERT INTO managers(id,title,manager_backend,manager_model,created_at,updated_at)
      VALUES ('flowers','Flowers','garden','small',1,1)`);
    tx.run(
      "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES('box','Box','computer','blue',0)",
    );
    tx.run("INSERT INTO agent_sign_in_machines(machine_id) VALUES('box')");
    tx.run("UPDATE tickets SET machine_id='box' WHERE id='t_tree'");
    return {
      read: (sql) =>
        sql.get(`SELECT
        (SELECT manager_account_id FROM managers WHERE id='flowers') AS local,
        (SELECT employee_account_id FROM tickets WHERE id='t_tree') AS cloud,
        (SELECT employee_account_id FROM tickets WHERE id='t_bush') AS named`),
      expected: { local: 'other', cloud: 'garden', named: 'garden' },
    };
  },
  ts_20270307_boss_chat_places() {
    // The Boss talks with the User only in the app until the User links a place.
    return {
      read: (sql) =>
        sql.get(
          'SELECT (SELECT count(*) FROM boss_chat_places) AS places,(SELECT count(*) FROM boss_chat_cards) AS cards',
        ),
      expected: { places: 0, cards: 0 },
    };
  },
  ts_20270308_starting_files() {
    // An updated home has no sets yet, so its agents start as before.
    return {
      read: (sql) => sql.get('SELECT count(*) AS files FROM starting_files'),
      expected: { files: 0 },
    };
  },
  ts_20270309_ticket_stage_files() {
    // A Ticket from before the update keeps its guide in its messages.
    return {
      read: (sql) => sql.get('SELECT count(*) AS tickets FROM ticket_stage_files'),
      expected: { tickets: 0 },
    };
  },
  ts_20270317_wrapped_writer() {
    return { read: (sql) => sql.all('SELECT * FROM wrapped_writer'), expected: [] };
  },
  ts_20270316_watch_accounts(tx) {
    if (!tx.get("SELECT 1 FROM sqlite_schema WHERE name='watch_scripts'"))
      return {
        read: (sql) => sql.all('SELECT id FROM watch_scripts WHERE legacy_account_id IS NULL'),
        expected: [],
      };
    tx.run(`INSERT INTO watch_scripts(id,actor_kind,actor_id,name,text,tested_text,every_seconds,created_at)
      VALUES('old_look','chief','chief','old_look','draft','live',120,1)`);
    return {
      read: (sql) =>
        sql.get(
          "SELECT text,tested_text,legacy_account_id,tested_legacy_account_id FROM watch_scripts WHERE id='old_look'",
        ),
      expected: {
        text: 'draft',
        tested_text: 'live',
        legacy_account_id: 'claude',
        tested_legacy_account_id: 'claude',
      },
    };
  },
  ts_20270315_message_history(tx) {
    const present = tx.get("SELECT 1 FROM sqlite_schema WHERE name='messages'");
    if (present) {
      tx.run(`INSERT INTO messages(message_id,recipient_kind,recipient_id,target,state,attempt_id,payload)
        VALUES ('old-question','chief','chief','{}','uncertain','old','{}')`);
      tx.run(`INSERT INTO tickets(id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json)
        VALUES ('t_old_note','Note','codex','done','none','{}',1,1,'{"stages":[{"id":"done"}]}')`);
      tx.run(`INSERT INTO ticket_step_attempts(ticket_id,stage,state,error_reason,opened_at,updated_at)
        VALUES ('t_old_note','done','errored','delivery uncertain',1,2)`);
    }
    return {
      read: (sql) => [
        sql.all("SELECT state FROM messages WHERE message_id='old-question'"),
        sql.all("SELECT state,error_reason FROM ticket_step_attempts WHERE ticket_id='t_old_note'"),
      ],
      expected: present
        ? [[{ state: 'discarded' }], [{ state: 'waiting', error_reason: null }]]
        : [[], []],
    };
  },
  ts_20270314_reviewer_accounts(tx) {
    if (!tx.get("SELECT 1 FROM sqlite_schema WHERE name='agent_accounts'"))
      return {
        read: (sql) =>
          sql.all(
            "SELECT id FROM tickets WHERE json_extract(ceiling_holder,'$.kind')='agent' AND instr(json_extract(ceiling_holder,'$.id'),'@')=0",
          ),
        expected: [],
      };
    tx.run(`INSERT INTO agent_accounts(account_id,backend_key,name,owner_kind,owner_id,is_default,created_at)
      VALUES ('rose_work','rose','Work','person','owner',1,1)`);
    const reviewer = { kind: 'agent', id: 'rose/family/model/high' };
    const workflow = {
      stages: [{ reviewer: reviewer.id, after_fail: [{ reviewer: 'rose/repair/' }] }],
    };
    tx.run("INSERT INTO worker_types VALUES('rose_type',999,?,1)", [JSON.stringify(workflow)]);
    tx.run(
      `INSERT INTO tickets(id,title,employee_backend,employee_account_id,stage,ceiling,field_values,created_at,updated_at,workflow_json,stage_reviewers,ceiling_holder,pending_proposal)
      VALUES ('t_rose','Rose','rose','rose','first','first','{}',1,1,?,?,?,'{}')`,
      [
        JSON.stringify(workflow),
        JSON.stringify({
          first: reviewer,
          next: reviewer,
          last: { kind: 'agent', id: 'rose@rose/named/' },
        }),
        JSON.stringify(reviewer),
      ],
    );
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,account_id) VALUES('c_rose','rose','.','{}',1,'rose')",
    );
    tx.run(
      "INSERT INTO agents(agent_key,conversation_id) VALUES('reviewer_t_rose/first/rose/family/model/high','c_rose')",
    );
    tx.run(
      "INSERT INTO needs(need_key,kind,recipient_kind,recipient_id,state,created_at,updated_at) VALUES('review_notice:t_rose:first:agent:rose/family/model/high','review_notice','reviewer','t_rose/first/rose/family/model/high','done',1,1)",
    );
    return {
      read: (sql) =>
        sql.get(`SELECT json_extract(stage_reviewers,'$.first.id') AS active_id,json_extract(ceiling_holder,'$.id') AS holder,
        json_extract(stage_reviewers,'$.next.id') AS future,json_extract(stage_reviewers,'$.last.id') AS named,
        json_extract(workflow_json,'$.stages[0].after_fail[0].reviewer') AS repair,
        (SELECT json_extract(definition_json,'$.stages[0].reviewer') FROM worker_types WHERE worker_type='rose_type') AS preset,
        (SELECT agent_key FROM agents WHERE conversation_id='c_rose') AS agent,
        (SELECT recipient_id FROM needs WHERE need_key='review_notice:t_rose:first:agent:rose@rose/family/model/high') AS recipient
        FROM tickets WHERE id='t_rose'`),
      expected: {
        active_id: 'rose@rose/family/model/high',
        holder: 'rose@rose/family/model/high',
        future: 'rose@rose_work/family/model/high',
        named: 'rose@rose/named/',
        repair: 'rose@rose_work/repair/',
        preset: 'rose@rose_work/family/model/high',
        agent: 'reviewer_t_rose/first/rose@rose/family/model/high',
        recipient: 't_rose/first/rose@rose/family/model/high',
      },
    };
  },
  ts_20270313_worker_type_accounts(tx) {
    if (!tx.get("SELECT 1 FROM sqlite_schema WHERE name='agent_accounts'"))
      return {
        read: (sql) =>
          sql.all(
            "SELECT worker_type FROM worker_types WHERE json_extract(definition_json,'$.profile.default_backend') IS NOT NULL AND json_extract(definition_json,'$.profile.default_account_id') IS NULL",
          ),
        expected: [],
      };
    tx.run(`INSERT INTO agent_accounts(account_id,backend_key,name,owner_kind,owner_id,is_default,created_at)
      VALUES ('nursery_work','nursery','Work','person','owner',1,1)`);
    for (const [name, profile] of Object.entries({
      nursery_a: { default_backend: 'nursery' },
      nursery_b: { default_backend: 'nursery', default_account_id: 'nursery_other' },
      nursery_c: { default_backend: 'farm' },
    }))
      tx.run('INSERT INTO worker_types VALUES(?,999,?,1)', [name, JSON.stringify({ profile })]);
    return {
      read: (sql) =>
        sql.all(
          "SELECT json_extract(definition_json,'$.profile.default_account_id') AS account FROM worker_types WHERE worker_type IN ('nursery_a','nursery_b','nursery_c') ORDER BY worker_type",
        ),
      expected: ['nursery_work', 'nursery_other', 'farm'].map((account) => ({ account })),
    };
  },
  ts_20270312_schedule_accounts(tx) {
    if (!tx.get("SELECT 1 FROM sqlite_schema WHERE name='agent_accounts'"))
      return {
        read: (sql) =>
          sql.all(
            "SELECT id FROM manager_schedules WHERE ticket IS NOT NULL AND json_extract(ticket,'$.input.employee_backend') IS NOT NULL AND json_extract(ticket,'$.input.employee_account_id') IS NULL",
          ),
        expected: [],
      };
    tx.run(`INSERT INTO agent_accounts(account_id,backend_key,name,owner_kind,owner_id,is_default,created_at)
      VALUES ('orchard_work','orchard','Work','person','owner',1,1)`);
    for (const machine of ['local', 'cloud']) {
      const ticket = {
        input: {
          machine_id: machine,
          employee_backend: 'orchard',
          employee_account_id: null,
          stage_reviewers: { pick: { kind: 'agent', id: 'orchard/model/low' } },
        },
        reviewers: { pick: { kind: 'agent', id: 'orchard@named/model/low' } },
        workflow: { stages: [{ after_fail: [{ reviewer: 'orchard/family/model/high' }] }] },
      };
      tx.run(
        "INSERT INTO manager_schedules(id,actor_kind,actor_id,name,timing,ticket,next_at) VALUES(?,'chief','chief',?,'{}',?,90)",
        ['fruit_' + machine, machine, JSON.stringify(ticket)],
      );
    }
    return {
      read: (sql) =>
        sql.all(`SELECT json_extract(ticket,'$.input.employee_account_id') AS worker,
        json_extract(ticket,'$.input.stage_reviewers.pick.id') AS reviewer,
        json_extract(ticket,'$.reviewers.pick.id') AS named,
        json_extract(ticket,'$.workflow.stages[0].after_fail[0].reviewer') AS repair
        FROM manager_schedules WHERE id IN ('fruit_local','fruit_cloud') ORDER BY id`),
      expected: ['orchard', 'orchard_work'].map((worker) => ({
        worker,
        reviewer: `orchard@${worker}/model/low`,
        named: 'orchard@named/model/low',
        repair: `orchard@${worker}/family/model/high`,
      })),
    };
  },
  ts_20270311_learning_tries(tx) {
    // All work that lost tries goes on by itself. Work that is done or waits for its day stays.
    // A home from before the notes has no such work, or reads it all again.
    const has_notes = tx.get("SELECT 1 FROM sqlite_schema WHERE name='learning_notes'");
    const rows = [
      ['unread', 'set_aside', 4, 9, null, 'read 0 0'],
      ['noted', 'set_aside', 4, 9, 'sources/notes/orchard', 'file 0 0'],
      ['trying', 'file', 2, 9, 'sources/notes/pears', 'file 0 0'],
      ['planned', 'read', 0, 9, null, 'read 0 9'],
      ['done', 'done', 1, 0, null, 'done 1 0'],
    ] as const;
    const works = has_notes ? rows : [];
    for (const [id, state, attempts, next_try_at, note] of works)
      tx.run(
        `INSERT INTO learning_work(kind,subject_id,moment,state,attempts,next_try_at,note,created_at,updated_at)
         VALUES('ticket',?,'2',?,?,?,?,1,1)`,
        [id, state, attempts, next_try_at, note],
      );
    return {
      read: (sql) =>
        sql
          .all<{ row: string }>(
            `SELECT subject_id||' '||state||' '||attempts||' '||next_try_at AS row
             FROM learning_work WHERE moment='2' ORDER BY rowid`,
          )
          .map(({ row }) => row),
      expected: works.map(([id, , , , , after]) => `${id} ${after}`),
    };
  },
  ts_20270216_learning(tx) {
    // A finished Ticket and a Worker type from before the update stay as they were.
    tx.run(
      `INSERT INTO worker_types VALUES('orchard',90,'{"worker_type":"orchard","stages":[]}',30)`,
    );
    tx.run(`INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,worker_type)
      VALUES ('t_orchard','Prune the pear tree','codex','done','none','{}',1,30,'{"stages":[{"id":"done"}]}','orchard')`);
    return {
      read: (sql) => ({
        ticket: sql.get(
          "SELECT title,stage,updated_at,without_memory,slowed_down FROM tickets WHERE id='t_orchard'",
        ),
        worker_type: sql.get(
          "SELECT definition_json,updated_at FROM worker_types WHERE worker_type='orchard'",
        ),
        // Work from before the memory is another Ticket, so the update puts nothing in the queue.
        rows: sql.get(`SELECT (SELECT count(*) FROM stage_versions)+(SELECT count(*) FROM stage_learning)
          +(SELECT count(*) FROM worker_type_learning)+(SELECT count(*) FROM learning_work) AS n`),
      }),
      expected: {
        ticket: {
          title: 'Prune the pear tree',
          stage: 'done',
          updated_at: 30,
          without_memory: 0,
          slowed_down: null,
        },
        worker_type: { definition_json: '{"worker_type":"orchard","stages":[]}', updated_at: 30 },
        rows: { n: 0 },
      },
    };
  },
  ts_20270217_learning_notes(tx) {
    // A note that waits for its filing is read again, and all other work stays as it was.
    const has_work = tx.get("SELECT 1 FROM sqlite_schema WHERE name='learning_work'");
    const waits = [
      ['ticket', 't_waits', 'file', 'sources/notes/waits'],
      ['ticket', 't_set_aside', 'set_aside', 'sources/notes/set-aside'],
      ['ticket', 't_done', 'done', 'sources/notes/done'],
      ['remove', 'ideas', 'file', 'A list for the User.'],
    ];
    // An older home has no such work before the update.
    const works = has_work ? waits : [];
    for (const work of works)
      tx.run(
        `INSERT INTO learning_work(kind,subject_id,state,note,moment,attempts,created_at,updated_at)
         VALUES(?,?,?,?,'1',2,1,1)`,
        work,
      );
    return {
      read: (sql) => ({
        work: sql.all(
          "SELECT subject_id,state,attempts,note FROM learning_work WHERE moment='1' ORDER BY rowid",
        ),
        notes: sql.all('SELECT * FROM learning_notes'),
      }),
      expected: {
        work: works.map(([, subject_id, state, note], index) => ({
          subject_id,
          state: index < 2 ? 'read' : state,
          // The step for the tries gives the other unfinished work its tries again.
          attempts: state === 'done' ? 2 : 0,
          note,
        })),
        notes: [],
      },
    };
  },
  ts_20270220_lessons_not_used(tx) {
    // The words of each message stay, in their order. An older home has no notes before the update.
    const has_notes = tx.get("SELECT 1 FROM sqlite_schema WHERE name='learning_notes'");
    const notes = has_notes
      ? [
          ['sources/notes/two', ['Say "why".', 'Zwei\nZeilen.']],
          ['sources/notes/none', []],
        ]
      : [];
    for (const [note, words] of notes)
      tx.run('INSERT INTO learning_notes(note,own_words) VALUES(?,?)', [
        note as string,
        JSON.stringify(words),
      ]);
    return {
      read: (sql) => sql.all('SELECT * FROM learning_notes ORDER BY rowid'),
      expected: notes.map(([note, words]) => ({
        note,
        own_words: JSON.stringify(
          (words as string[]).map((text) => ({ text, answers: '', answered: null })),
        ),
        not_used: '[]',
      })),
    };
  },
  ts_20270218_waiting_claims() {
    // The switch is off after the update, so no claim waits.
    return {
      read: (sql) => sql.get('SELECT count(*) AS cards FROM waiting_claims'),
      expected: { cards: 0 },
    };
  },
  ts_20270221_manager_frames(tx) {
    // The goal of each Manager waits for its file.
    const goal = 'Grow ferns.\n\nThe Boss said: never water them.';
    const { id } = tx.get<{ id: string }>("SELECT id FROM managers WHERE title='Garden'")!;
    tx.run('UPDATE managers SET goal=? WHERE id=?', [goal, id]);
    const has_drafts = !!tx.get(
      "SELECT 1 FROM pragma_table_info('manager_packages') WHERE name='draft'",
    );
    if (has_drafts)
      tx.run('UPDATE manager_packages SET draft=?,draft_revision=3', [
        JSON.stringify({ title: 'Ferns', goal }),
      ]);
    const drafts = has_drafts ? tx.all('SELECT 1 FROM manager_packages').length : 0;
    return {
      read: (sql) => ({
        managers: sql.all("SELECT title,unwritten_frame FROM managers WHERE title='Garden'"),
        drafts: sql.all(
          'SELECT draft,draft_revision FROM manager_packages WHERE draft IS NOT NULL',
        ),
      }),
      expected: {
        managers: [
          {
            title: 'Garden',
            unwritten_frame: `This was your goal in Regular Staff. Keep what the User said they want, and take out each limit that did not come from them.\n\n${goal}`,
          },
        ],
        drafts: Array.from({ length: drafts }, () => ({
          draft: '{"title":"Ferns"}',
          draft_revision: 3,
        })),
      },
    };
  },
  ts_20270220_message_pages() {
    // No message from before the update gets a live page.
    return {
      read: (sql) => sql.get('SELECT count(*) AS pages FROM conversation_message_pages'),
      expected: { pages: 0 },
    };
  },
  ts_20270213_project_repositories(tx) {
    // The code of each project from before the update becomes its main repository.
    const has_columns = tx.get(
      "SELECT 1 FROM pragma_table_info('projects') WHERE name='repository_url'",
    );
    const projects: [string, string | null, string | null][] = [
      ['fern_app', 'https://github.com/fern/shop-app.git', 'staging'],
      ['fern_logs', 'git@github.com:fern/logs', null],
      ['fern_plain', null, null],
    ];
    for (const [id, repository_url, default_branch] of has_columns ? projects : [])
      tx.run(
        'INSERT INTO projects(id,name,summary,created_at,updated_at,repository_url,default_branch) VALUES(?,?,?,7,8,?,?)',
        [id, id, 'Ferns', repository_url, default_branch],
      );
    return {
      read: (sql) => ({
        projects: sql.all(
          "SELECT id,name,summary,created_at,updated_at FROM projects WHERE id LIKE 'fern%' ORDER BY id",
        ),
        repositories: sql.all(
          "SELECT project_id,name,repository_url,default_branch,ticket_use,created_at FROM project_repositories WHERE project_id LIKE 'fern%' ORDER BY project_id",
        ),
        ticket_repositories: sql.all('SELECT * FROM ticket_repositories'),
        old_columns: sql.all(
          "SELECT name FROM pragma_table_info('projects') WHERE name IN ('repository_url','default_branch')",
        ),
        triggers: sql.all(
          "SELECT name FROM sqlite_schema WHERE name GLOB 'navigation_projects_*' ORDER BY name",
        ),
      }),
      expected: {
        projects: has_columns
          ? projects.map(([id]) => ({
              id,
              name: id,
              summary: 'Ferns',
              created_at: 7,
              updated_at: 8,
            }))
          : [],
        repositories: has_columns
          ? [
              {
                project_id: 'fern_app',
                name: 'shop-app',
                repository_url: 'https://github.com/fern/shop-app.git',
                default_branch: 'staging',
                ticket_use: 'main',
                created_at: 7,
              },
              {
                project_id: 'fern_logs',
                name: 'logs-2',
                repository_url: 'https://github.com/fern/logs.git',
                default_branch: null,
                ticket_use: 'main',
                created_at: 7,
              },
            ]
          : [],
        ticket_repositories: [],
        old_columns: [],
        triggers: [
          { name: 'navigation_projects_delete' },
          { name: 'navigation_projects_insert' },
          { name: 'navigation_projects_update' },
        ],
      },
    };
  },
  ts_20270210_review_places() {
    // Review stays oldest first after the update.
    return {
      read: (sql) => sql.get('SELECT count(*) AS places FROM review_places'),
      expected: { places: 0 },
    };
  },
  ts_20270207_machine_removal(tx) {
    // Each machine from before the update stays on the list.
    tx.run(
      "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES('fern-machine','Fern','laptop','sand',0)",
    );
    return {
      read: (sql) =>
        sql.get(
          "SELECT name,icon,color,is_home,removed_at_ms,kept_work_json FROM machines WHERE machine_id='fern-machine'",
        ),
      expected: {
        name: 'Fern',
        icon: 'laptop',
        color: 'sand',
        is_home: 0,
        removed_at_ms: null,
        kept_work_json: null,
      },
    };
  },
  ts_20270104_device_notifications(tx) {
    // Existing tokens keep every fact and name no app until that app registers again.
    const has = (table: string) => !!tx.get('SELECT 1 FROM sqlite_schema WHERE name=?', [table]);
    const apns = has('notification_apns_devices');
    if (apns)
      tx.run(`INSERT INTO notification_apns_devices
        (device_id,owner_id,device_token,bundle_id,environment,registration_version,created_at,updated_at)
        VALUES('fern-token-row','owner','fern-token','app.example','production',3,10,20)`);
    tx.run(`INSERT INTO notification_push_subscriptions(subscription_id,endpoint,p256dh,auth,created_at,updated_at)
      VALUES('birch-sub','https://push.example/birch','p256dh-key','auth-key',10,20)`);
    return {
      read: (sql) => ({
        apns: sql.all(
          "SELECT device_token,registration_version,updated_at,client_device_id FROM notification_apns_devices WHERE device_id='fern-token-row'",
        ),
        web: sql.all(
          "SELECT endpoint,updated_at,client_device_id FROM notification_push_subscriptions WHERE subscription_id='birch-sub'",
        ),
      }),
      expected: {
        apns: apns
          ? [
              {
                device_token: 'fern-token',
                registration_version: 3,
                updated_at: 20,
                client_device_id: null,
              },
            ]
          : [],
        web: [{ endpoint: 'https://push.example/birch', updated_at: 20, client_device_id: null }],
      },
    };
  },
  ts_20270105_manager_archive(tx) {
    // A settled Manager stays settled and an active one stays active. Nothing starts archived.
    tx.run(
      'UPDATE managers SET settled=1 WHERE id=(SELECT id FROM managers ORDER BY title LIMIT 1)',
    );
    const before = tx.all<{ title: string; settled: number }>(
      'SELECT title,settled FROM managers ORDER BY title',
    );
    assert.equal(before[0].settled, 1);
    return {
      read: (sql) =>
        sql.all("SELECT title,settled,archived_at FROM managers WHERE id<>'chief' ORDER BY title"),
      expected: before.map((row) => ({ ...row, archived_at: null })),
    };
  },
  ts_20270106_one_attention(tx) {
    // The conversation, its events and its read mark survive. Only the unused mark and the alert
    // checkpoint go, and a value that the old release published gets the question list.
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
      identity_environment_variables,created_at,owner_read_through_sequence)
      VALUES('moss','codex','garden','full',2,'[]',1,1)`);
    tx.run(`INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at)
      VALUES('moss',1,'message_to_owner','{"text":"Watered"}',2),('moss',2,'turn_ended','{"ending":"failed"}',3)`);
    tx.run("INSERT INTO conversation_error_acknowledgements VALUES('moss',2)");
    if (tx.get("SELECT 1 FROM sqlite_schema WHERE name='conversation_attention_checkpoints'"))
      tx.run(
        `INSERT OR REPLACE INTO conversation_attention_checkpoints VALUES('moss',1,'{}','{}')`,
      );
    tx.run(`INSERT OR REPLACE INTO signal_publication_values VALUES('moss',0,
      '{"attention":{"activity":"idle","awaiting_answer":false,"last_turn_failed":false,"signal":{"message_for_owner":false,"working":false}}}')`);
    return {
      read: (sql) => ({
        events: sql.all(
          "SELECT sequence,kind,payload,created_at FROM conversation_events WHERE conversation_id='moss' ORDER BY sequence",
        ),
        read_through: sql.get(
          "SELECT owner_read_through_sequence AS sequence FROM conversations WHERE conversation_id='moss'",
        ),
        questions: sql.get(
          "SELECT json_extract(value,'$.attention.open_questions') AS list FROM signal_publication_values WHERE conversation_id='moss'",
        ),
        leftovers: sql.all(
          "SELECT name FROM sqlite_schema WHERE sql LIKE '%conversation_error_acknowledgements%' OR sql LIKE '%conversation_attention_checkpoints%'",
        ),
      }),
      expected: {
        events: [
          { sequence: 1, kind: 'message_to_owner', payload: '{"text":"Watered"}', created_at: 2 },
          { sequence: 2, kind: 'turn_ended', payload: '{"ending":"failed"}', created_at: 3 },
        ],
        read_through: { sequence: 1 },
        questions: { list: '[]' },
        leftovers: [],
      },
    };
  },
  ts_20270110_agent_revocation(tx) {
    // Each agent keeps its owner and its end. The upgrade takes the rights of none.
    tx.run(
      "INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES('beds',7,?)",
      [HOME_MACHINE_ID],
    );
    const agents = [
      { child_id: 'digs', principal_kind: 'ticket', principal_id: 't_beds', closed_at_ms: null },
      { child_id: 'gone', principal_kind: 'manager', principal_id: 'm_garden', closed_at_ms: 9 },
    ];
    for (const agent of agents)
      tx.run(
        "INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms,closed_at_ms) VALUES('beds',?,'talk',?,?,8,?)",
        [agent.child_id, agent.principal_kind, agent.principal_id, agent.closed_at_ms],
      );
    return {
      read: (sql) =>
        sql.all(
          "SELECT child_id,principal_kind,principal_id,closed_at_ms,revoked_at_ms FROM executor_child_assignments WHERE executor_incarnation='beds' ORDER BY child_id",
        ),
      expected: agents.map((agent) => ({ ...agent, revoked_at_ms: null })),
    };
  },
  ts_20270112_command_runs(tx) {
    // The new table starts empty, so no finished step gains a run.
    assert.equal(tx.get("SELECT 1 FROM sqlite_schema WHERE name='command_runs'"), undefined);
    // Attempts survive, and none from before the step is a rerun that a Worker asked for. A release
    // from before Step Attempts has none to compare.
    const attempts = tx.get("SELECT 1 FROM sqlite_schema WHERE name='ticket_step_attempts'")
      ? tx.all<object>('SELECT attempt_id,ticket_id,stage FROM ticket_step_attempts ORDER BY 1')
      : null;
    return {
      read: (sql) => ({
        runs: sql.all('SELECT * FROM command_runs'),
        marked: sql.all('SELECT * FROM ticket_step_attempts WHERE rerun_by_worker!=0'),
        attempts:
          attempts &&
          sql.all('SELECT attempt_id,ticket_id,stage FROM ticket_step_attempts ORDER BY 1'),
      }),
      expected: { runs: [], marked: [], attempts },
    };
  },
  ts_20270131_old_queued_messages(tx) {
    // The message of two days ago is recorded as not sent, with its text and without a notice to
    // its sender. The new one keeps its place, also after a later message went out.
    const hours = (count: number) => Date.now() - count * 3_600_000;
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
      identity_environment_variables,created_at) VALUES('sage','codex','garden','full',1,'[]',1)`);
    tx.run(`INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at)
      VALUES('sage',1,'prompt','{"text":"Later","sender_label":"Owner","mode":"send_now"}',2)`);
    const queued = !!tx.get(
      "SELECT 1 FROM sqlite_schema WHERE name='conversation_held_prompts' AND type='table'",
    );
    const canonical = (id: string, text: string) => ({
      text,
      sender_label: 'Fern',
      sender_message_id: id,
      sender: { kind: 'manager', id: 'fern' },
      recipient: { kind: 'chief', id: 'chief' },
    });
    if (queued)
      for (const [position, id, text, sent_at, uncertain] of [
        [0, 'old', 'Prune the roses', hours(48), false],
        [1, 'unsure', 'Mow the lawn', hours(48), true],
        [2, 'new', 'Water the ferns', hours(2), false],
      ] as const) {
        const words = canonical(id, text);
        tx.run('INSERT INTO conversation_held_prompts VALUES(?,?,?,?,0,NULL)', [
          `sage-${id}`,
          'sage',
          position,
          JSON.stringify({
            ...words,
            snapshot_sent_at_unix_milliseconds: sent_at,
            delivery_uncertain: uncertain,
            canonical: JSON.stringify({ ...words, mode: 'queue' }),
          }),
        ]);
        tx.run(
          `INSERT INTO recipient_deliveries(submission_id,recipient_kind,recipient_id,conversation_id,
          generation,payload,state,attempt_id) VALUES(?,'chief','chief','sage','1','{}','held','a')`,
          [`sage:${id}`],
        );
      }
    const needs = queued && !!tx.get("SELECT 1 FROM sqlite_schema WHERE name='needs'");
    if (needs)
      for (const [key, kind, message] of [
        ['sage-written', 'turn_failure_notice', 'old'],
        ['sage-derived', 'review_notice', 'old'],
        ['sage-waiting', 'turn_failure_notice', 'new'],
      ])
        tx.run(
          `INSERT INTO needs(need_key,kind,recipient_kind,recipient_id,summary,state,submission_id,created_at,updated_at)
          VALUES(?,?,'chief','chief','Sage','in_flight',?,10,11)`,
          [key, kind, message],
        );
    return {
      read: (sql) => ({
        queue: sql.all(
          "SELECT message_id AS id FROM messages WHERE conversation_id='sage' AND state='waiting' ORDER BY queue_order",
        ),
        deliveries: sql.all(
          "SELECT message_id AS id,state FROM messages WHERE conversation_id='sage' ORDER BY message_order",
        ),
        chat: sql
          .all<{ sequence: number; kind: string; payload: string }>(
            "SELECT sequence,kind,payload FROM conversation_events WHERE conversation_id='sage' AND sequence>1",
          )
          .map((row) => ({ ...row, payload: JSON.parse(row.payload) })),
        latest: sql.get(
          "SELECT latest_sequence AS sequence FROM conversations WHERE conversation_id='sage'",
        ),
        // The sender hears nothing. A written notice goes, so that its key is free for the next one.
        notices: sql.all(
          "SELECT need_key,state FROM needs WHERE kind='delivery_failure_notice' OR need_key GLOB 'sage-*' ORDER BY need_key",
        ),
      }),
      expected: queued
        ? {
            queue: [{ id: 'new' }],
            deliveries: [
              { id: 'old', state: 'discarded' },
              { id: 'unsure', state: 'discarded' },
              { id: 'new', state: 'waiting' },
            ],
            chat: [
              {
                sequence: 2,
                kind: 'prompt_discarded',
                payload: {
                  ...canonical('old', 'Prune the roses'),
                  suppression_reason: 'waited_more_than_one_day_before_an_update',
                },
              },
            ],
            latest: { sequence: 2 },
            notices: needs
              ? [
                  { need_key: 'sage-derived', state: 'done' },
                  { need_key: 'sage-waiting', state: 'in_flight' },
                ]
              : [],
          }
        : { queue: [], deliveries: [], chat: [], latest: { sequence: 1 }, notices: [] },
    };
  },
  ts_20270205_messages(tx) {
    const has = (name: string) =>
      tx.get('SELECT 1 FROM sqlite_schema WHERE name=?', [name]) !== undefined;
    if (!has('agent_message_acceptances') || !has('recipient_deliveries'))
      return {
        read: (sql) => sql.all("SELECT * FROM messages WHERE conversation_id='rue'"),
        expected: [],
      };
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
      identity_environment_variables,created_at) VALUES('rue','codex','garden','full',9,'[]',1)`);
    const words = (id: string, text: string, sender = { kind: 'owner', id: 'owner' }) => ({
      sender_message_id: id,
      text,
      sender_label: 'Rue',
      sender,
      recipient: { kind: 'chief', id: 'chief' },
      recovery_references: [],
    });
    const deliver = (
      id: string,
      state: string,
      outcome: object | null = null,
      payload = words(id, id),
    ) =>
      tx.run(
        `INSERT INTO recipient_deliveries(submission_id,recipient_kind,recipient_id,conversation_id,generation,payload,
          state,attempt_id,outcome,settled_at) VALUES(?,'chief','chief','rue','target',?,?,?,?,?)`,
        [
          `rue:${id}`,
          JSON.stringify(payload),
          state,
          `try-${id}`,
          outcome && JSON.stringify(outcome),
          outcome ? Date.now() : null,
        ],
      );
    const wait = (
      id: string,
      position: number,
      values: object = {},
      dispatching = 0,
      entry = `held-${id}`,
    ) =>
      tx.run('INSERT INTO conversation_held_prompts VALUES(?,?,?,?,?,NULL)', [
        entry,
        'rue',
        position,
        JSON.stringify({
          ...words(id, id),
          held_prompt_id: `held-${id}`,
          snapshot_sent_at_unix_milliseconds: Date.now(),
          queue_reason: 'steer_refused',
          canonical: JSON.stringify(words(id, id)),
          ...values,
        }),
        dispatching,
      ]);
    const chat = (sequence: number, kind: string, id: string, text: string, values: object = {}) =>
      tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,2)', [
        'rue',
        sequence,
        kind,
        JSON.stringify({ ...words(id, text), mode: 'steer', ...values }),
      ]);
    // The queue was put in another order than the messages came.
    for (const id of ['later in queue', 'first in queue', 'sending']) deliver(id, 'held');
    wait('sending', 0, {}, 1);
    wait('first in queue', 1);
    wait('later in queue', 2);
    // The agent refused this steer after a restart. It waits again, and its old entry stayed.
    wait('later in queue', 4, {}, 1, 'held-as-steer');
    tx.run("UPDATE recipient_deliveries SET state='dispatching' WHERE submission_id='rue:sending'");
    tx.run(
      "INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES('rue-lease',7,?)",
      [HOME_MACHINE_ID],
    );
    tx.run(
      `INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,command_json,
        state,created_at_ms,machine_id) VALUES('rue-command','rue-lease','write_prompt','rue','child','{}','delivered',1,?)`,
      [HOME_MACHINE_ID],
    );
    tx.run(
      "INSERT INTO recipient_delivery_commands VALUES('rue-command','rue:sending','try-sending')",
    );
    deliver('not placed', 'pending');
    deliver('uncertain', 'uncertain', { fate: 'uncertain' });
    deliver('unsure in queue', 'held');
    wait('unsure in queue', 3, { delivery_uncertain: true });
    deliver('refused', 'refused', { fate: 'refused', refusal_reason: 'backend_rejected_prompt' });
    chat(3, 'prompt_delivery_refused', 'refused', 'refused', {
      refusal_reason: 'backend_rejected_prompt',
      refusal_detail: 'Too long',
    });
    deliver('old cleanup', 'awaiting_lifecycle');
    const agent = { kind: 'ticket', id: 't_rue' };
    const receipts: Record<string, string> = {};
    const digests: Record<string, string> = {};
    const accept = (id: string, kind: string, disposition: string, result: object, text = id) => {
      const envelope = {
        sender_id: 'sender',
        conversation_id: kind === 'owner' ? 'rue' : 'other',
        sequence: 4,
        submission_id: id,
        kind: 'cli_write',
        payload: { operation: 'message.send', arguments: { body: { message: text } } },
        file_dependencies: [],
      };
      const receipt = {
        sender_id: 'sender',
        submission_id: id,
        disposition,
        accepted_at_vps_ms: 7,
        result,
      };
      receipts[id] = JSON.stringify(receipt);
      digests[id] = agent_request_digest(envelope as never, 'machine', agent as never);
      tx.run('INSERT INTO agent_message_acceptances VALUES(?,?,?,?,?,?,?,0,0,?)', [
        id,
        'machine',
        'sender',
        envelope.conversation_id,
        kind,
        kind,
        1,
        JSON.stringify({
          submission_id: id,
          machine_id: 'machine',
          source: agent,
          envelope,
          recipient: { kind, id: kind },
          message: text,
          target_conversation_id: disposition === 'refused' ? null : 'rue',
          receipt,
        }),
      ]);
    };
    deliver(
      'from an agent',
      'delivered',
      { fate: 'injected' },
      words('from an agent', 'from an agent', agent),
    );
    accept('from an agent', 'chief', 'accepted', { fate: 'accepted' });
    accept('words in chat', 'chief', 'accepted', { fate: 'accepted' });
    chat(4, 'prompt', 'words in chat', 'words in chat');
    accept('words lost', 'chief', 'accepted', { fate: 'accepted' });
    chat(5, 'prompt', 'words lost', 'other words');
    accept('to the User', 'owner', 'accepted', { fate: 'recorded' });
    chat(6, 'message_to_owner', 'to the User', 'to the User');
    accept('too late', 'chief', 'refused', { error: { code: 'timed_out', message: 'Send again' } });
    const send = (id: string, response: object | null) =>
      tx.run(
        'INSERT INTO owner_send_receipts(owner_kind,owner_id,message_id,body_digest,conversation_id,response) VALUES(?,?,?,?,?,?)',
        ['chief', 'chief', id, `digest ${id}`, 'rue', response && JSON.stringify(response)],
      );
    send('refused', null);
    send('settled long ago', { conversation_id: 'rue', fate: 'injected' });
    send('never taken', null);
    const row = (
      id: string,
      state: string,
      text: string | null,
      outcome: object | null = null,
      values: object = {},
    ) => ({ id, state, text, outcome, digest: null, receipt: null, ...values });
    const from_agent = (id: string) => ({ digest: digests[id], receipt: receipts[id] });
    return {
      read: (sql) => ({
        messages: sql
          .all<{ outcome: string | null }>(
            `SELECT message_id AS id,state,json_extract(payload,'$.text') AS text,outcome,request_digest AS digest,receipt
              FROM messages WHERE conversation_id='rue' OR message_id='too late' ORDER BY message_order`,
          )
          .map((message) => ({
            ...message,
            outcome: message.outcome && JSON.parse(message.outcome),
          })),
        queue: sql.all(
          "SELECT message_id AS id,json_extract(payload,'$.queue_reason') AS reason FROM messages WHERE conversation_id='rue' AND queue_order IS NOT NULL ORDER BY queue_order",
        ),
        commands: sql.all(
          "SELECT command_id,m.message_id AS id,c.attempt_id=m.attempt_id AS current FROM message_commands c JOIN messages m USING(message_order) WHERE m.conversation_id='rue'",
        ),
        twice: sql.all(
          "SELECT payload FROM messages WHERE payload LIKE '%canonical%' OR payload LIKE '%held_prompt_id%'",
        ),
        old_tables: sql.all(
          "SELECT name FROM sqlite_schema WHERE type='table' AND (name LIKE 'recipient_deliver%' OR name LIKE '%held_prompts' OR name LIKE 'owner_send%' OR name LIKE 'agent_message%')",
        ),
      }),
      expected: {
        messages: [
          row('later in queue', 'waiting', 'later in queue'),
          row('first in queue', 'waiting', 'first in queue'),
          row('sending', 'sending', 'sending'),
          row('not placed', 'waiting', 'not placed'),
          row('uncertain', 'discarded', 'uncertain', { fate: 'recorded' }),
          row('unsure in queue', 'discarded', 'unsure in queue', { fate: 'recorded' }),
          row(
            'refused',
            'refused',
            'refused',
            { fate: 'refused', refusal_reason: 'backend_rejected_prompt', reason: 'Too long' },
            { digest: 'digest refused' },
          ),
          row('old cleanup', 'discarded', 'old cleanup', { fate: 'recorded' }),
          row(
            'from an agent',
            'delivered',
            'from an agent',
            { fate: 'injected' },
            from_agent('from an agent'),
          ),
          row(
            'words in chat',
            'delivered',
            null,
            { fate: 'injected' },
            from_agent('words in chat'),
          ),
          row(
            'words lost',
            'delivered',
            'words lost',
            { fate: 'injected' },
            from_agent('words lost'),
          ),
          row('to the User', 'delivered', null, { fate: 'recorded' }, from_agent('to the User')),
          row(
            'too late',
            'refused',
            'too late',
            { fate: 'refused', refusal_reason: 'timed_out', reason: 'Send again' },
            from_agent('too late'),
          ),
          row(
            'settled long ago',
            'delivered',
            null,
            { fate: 'injected' },
            { digest: 'digest settled long ago' },
          ),
        ],
        queue: [
          { id: 'sending', reason: 'steer_refused' },
          { id: 'first in queue', reason: 'steer_refused' },
          { id: 'later in queue', reason: 'steer_refused' },
        ],
        commands: [{ command_id: 'rue-command', id: 'sending', current: 1 }],
        twice: [],
        old_tables: [],
      },
    };
  },
  ts_20270206_chief_manager(tx) {
    // The Boss keeps its chat, page, recap, look, model, Tickets, alerts and switches.
    const looks = !!tx.get(
      "SELECT 1 FROM pragma_table_info('chief_settings') WHERE name='avatar_character'",
    );
    tx.run(`INSERT INTO chief_settings(employee_id,label,employee_backend,employee_launch_model,employee_launch_reasoning_effort,recap)
      VALUES('chief_of_staff','The Boss','codex','pine','high','Two beds wait.')
      ON CONFLICT(employee_id) DO UPDATE SET label=excluded.label,employee_backend=excluded.employee_backend,
        employee_launch_model=excluded.employee_launch_model,employee_launch_reasoning_effort=excluded.employee_launch_reasoning_effort,
        recap=excluded.recap`);
    const dated = !!tx.get(
      "SELECT 1 FROM pragma_table_info('chief_settings') WHERE name='recap_updated_at'",
    );
    if (dated) tx.run('UPDATE chief_settings SET recap_updated_at=70');
    if (looks)
      tx.run(
        "UPDATE chief_settings SET avatar_character='wizard',avatar_eyes='round',colour='colour-4'",
      );
    tx.run(`INSERT INTO chief_page(singleton,page,page_revision) VALUES(1,'{"blocks":[]}',6)
      ON CONFLICT(singleton) DO UPDATE SET page=excluded.page,page_revision=excluded.page_revision`);
    tx.run(`INSERT INTO agents(agent_key,conversation_id) VALUES('chief_of_staff','pond')
      ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id`);
    const garden = tx.get<{ id: string }>("SELECT id FROM managers WHERE title='Garden'")!.id;
    for (const [id, manager_id] of [
      ['boss_ticket', null],
      ['garden_ticket', garden],
    ])
      tx.run(
        `INSERT INTO tickets (id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json,manager_id,manager_kind,project_id)
        VALUES (?,?,'codex','needs_brief','none','{}',1,30,
        '{"stages":[{"id":"needs_brief","gating_field":"brief"},{"id":"done"}]}',?,?,'p')`,
        [id, id, manager_id, manager_id ? 'manager' : 'chief'],
      );
    tx.run(
      "INSERT INTO notification_attention_edges(subject_kind,subject_id,notification_type,generation,occurred_at,decided) VALUES('agent','chief_of_staff','awaiting_reply',7,40,1)",
    );
    tx.run(
      "INSERT INTO notification_attention_state(subject_kind,subject_id,notification_type,active,generation) VALUES('agent','chief_of_staff','awaiting_reply',1,7)",
    );
    tx.run(
      "INSERT OR REPLACE INTO notification_preferences VALUES('chief_of_staff','errored',0,5),('tickets','errored',1,5)",
    );
    return {
      read: (sql) => ({
        boss: sql.get(
          'SELECT title,unwritten_frame,project_id,manager_backend,manager_model,manager_reasoning_effort,settled,archived_at,recap,recap_updated_at,page,page_revision,avatar_default_character,avatar_default_eyes,avatar_character,avatar_eyes,colour_default,colour FROM managers WHERE id=?',
          ['chief'],
        ),
        chat: sql.all(
          "SELECT agent_key FROM agents WHERE conversation_id='pond' OR agent_key='chief_of_staff'",
        ),
        tickets: sql.all(
          "SELECT id,manager_id='chief' AS boss,updated_at FROM tickets WHERE id IN ('boss_ticket','garden_ticket') ORDER BY id",
        ),
        alerts: sql.all(
          'SELECT e.subject_kind,e.subject_id,e.generation,e.decided,s.active FROM notification_attention_edges e JOIN notification_attention_state s USING(subject_kind,subject_id,notification_type,generation) WHERE e.occurred_at=40',
        ),
        switches: sql.all(
          'SELECT subject_key,enabled FROM notification_preferences WHERE updated_at=5 ORDER BY subject_key',
        ),
        old: sql.all(
          "SELECT name FROM sqlite_schema WHERE name LIKE 'chief_settings%' OR name='chief_page' OR (type='trigger' AND sql LIKE '%chief_of_staff%') UNION ALL SELECT name FROM pragma_table_info('tickets') WHERE name='manager_kind'",
        ),
        protections: sql.all(
          "SELECT name FROM sqlite_schema WHERE type='trigger' AND name LIKE 'chief_manager_%' ORDER BY name",
        ),
      }),
      expected: {
        boss: {
          title: 'The Boss',
          unwritten_frame: '',
          project_id: null,
          manager_backend: 'codex',
          manager_model: 'pine',
          manager_reasoning_effort: 'high',
          settled: 0,
          archived_at: null,
          recap: 'Two beds wait.',
          recap_updated_at: dated ? 70 : null,
          page: '{"blocks":[]}',
          page_revision: 6,
          avatar_default_character: 'centurion',
          avatar_default_eyes: 'deadpan',
          avatar_character: looks ? 'wizard' : null,
          avatar_eyes: looks ? 'round' : null,
          colour_default: 'colour-steel',
          colour: looks ? 'colour-4' : null,
        },
        chat: [{ agent_key: 'manager_chief' }],
        tickets: [
          { id: 'boss_ticket', boss: 1, updated_at: 30 },
          { id: 'garden_ticket', boss: 0, updated_at: 30 },
        ],
        alerts: [
          { subject_kind: 'manager', subject_id: 'chief', generation: 7, decided: 1, active: 1 },
        ],
        switches: [
          { subject_key: 'chief', enabled: 0 },
          { subject_key: 'tickets', enabled: 1 },
        ],
        old: [],
        protections: [{ name: 'chief_manager_stays' }, { name: 'chief_manager_stays_active' }],
      },
    };
  },
  ts_20270214_urgent_message_preference(tx) {
    // An earlier fixture can already hold these switches.
    for (const [subject, type, enabled] of [
      ['managers', 'awaiting_reply', 0],
      ['panels', 'stall_alarm', 0],
      ['tickets', 'assigned', 1],
    ])
      tx.run('INSERT OR REPLACE INTO notification_preferences VALUES(?,?,?,214)', [
        subject,
        type,
        enabled,
      ]);
    return {
      read: (sql) => ({
        switches: sql.all(
          'SELECT subject_key,notification_type,enabled FROM notification_preferences WHERE updated_at=214 ORDER BY subject_key',
        ),
        accepts_urgent: sql.get(
          "SELECT sql LIKE '%''urgent''%' AND sql LIKE '%''urgent_message''%' AS yes FROM sqlite_schema WHERE name='notification_preferences'",
        ),
      }),
      expected: {
        switches: [
          { subject_key: 'managers', notification_type: 'awaiting_reply', enabled: 0 },
          { subject_key: 'panels', notification_type: 'stall_alarm', enabled: 0 },
          { subject_key: 'tickets', notification_type: 'assigned', enabled: 1 },
        ],
        accepts_urgent: { yes: 1 },
      },
    };
  },
  ts_20270212_connections() {
    // New tables only, and a later step takes the approvals of scripts into its own table. A home has no connected account and no switch before this step.
    const tables = [
      'connection_accounts',
      'connection_tool_choices',
      'connection_permission_changes',
      'connection_cards',
      'connection_card_delivery_attempts',
      'connection_files',
      'connection_dangerous_mode',
      'connection_store',
    ];
    return {
      // The GitHub step adds its own account.
      read: (sql) =>
        tables.map((table) =>
          sql.get<{ rows: number }>(
            `SELECT count(*) AS rows FROM ${table}` +
              (table === 'connection_accounts' ? " WHERE service!='github'" : ''),
          ),
        ),
      expected: tables.map(() => ({ rows: 0 })),
    };
  },
  ts_20270213_connection_keys(tx) {
    const [saved] = old_saved_keys.credentials;
    const { metadata } = saved!;
    tx.run(
      `INSERT INTO credentials(id,scheme,name,auth_kind,encryption_version,encryption_context,nonce,
        ciphertext,revision,created_at,updated_at) VALUES(?,'local',?,?,?,?,?,?,4,5,6)`,
      [
        metadata.id,
        metadata.reference.name,
        metadata.auth_kind,
        saved!.version,
        Buffer.from(saved!.associated_data_hex, 'hex'),
        Buffer.from(saved!.nonce_hex, 'hex'),
        Buffer.from(saved!.ciphertext_hex, 'hex'),
      ],
    );
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
      identity_environment_variables,created_at) VALUES('keys','codex','garden','full',0,'[]',1)`);
    tx.run(
      `INSERT INTO credential_requests VALUES('asked','keys','chief','chief','{}','{"state":"pending"}',7,8)`,
    );
    tx.run(
      `INSERT INTO credential_request_delivery_attempts VALUES('told','asked','sent','Saved.','queued',NULL,9)`,
    );
    return {
      read: (sql) => ({
        keys: sql.all('SELECT * FROM connection_keys'),
        to_move: sql.all('SELECT key_id FROM connection_keys_to_move'),
        requests: sql.all('SELECT * FROM connection_key_requests'),
        attempts: sql.all(
          'SELECT attempt_id,request_id,status FROM connection_key_request_delivery_attempts',
        ),
        old: sql.all("SELECT name FROM sqlite_schema WHERE name LIKE 'credentials%'"),
      }),
      expected: {
        keys: [
          {
            key_id: metadata.id,
            name: metadata.reference.name,
            auth_kind: metadata.auth_kind,
            header_name: null,
            revision: 4,
            created_at: 5,
            updated_at: 6,
          },
        ],
        to_move: [{ key_id: metadata.id }],
        requests: [
          {
            request_id: 'asked',
            conversation_id: 'keys',
            requester_kind: 'chief',
            requester_id: 'chief',
            request_json: '{}',
            body: '{"state":"pending"}',
            created_at: 7,
            updated_at: 8,
          },
        ],
        attempts: [{ attempt_id: 'told', request_id: 'asked', status: 'queued' }],
        old: [],
      },
    };
  },
  ts_20270214_github_connection(tx) {
    // A home with code on GitHub asks once for the sign-in. An SSH address
    // becomes the HTTPS address. An address with a login and one of another host stay.
    const garden = 'https://github.com/invented/garden.git';
    const addresses: [before: string, after: string][] = [
      ['ssh://git@ssh.github.com:443/invented/garden', garden],
      ['git@github.com:invented/garden.git', garden],
      [garden, garden],
      ...[
        'https://invented@github.com/invented/garden',
        'https://mira:invented@git.example/garden.git',
        'git@github.example.com:invented/garden',
      ].map((address): [string, string] => [address, address]),
    ];
    // They are the newest Projects, because the colour step numbers the Projects by age.
    const has_address = tx.get(
      "SELECT 1 FROM pragma_table_info('projects') WHERE name='repository_url'",
    );
    for (const [index, [address]] of has_address ? addresses.entries() : [])
      tx.run(
        "INSERT INTO projects(id,name,summary,folder_path,repository_url,default_branch,created_at,updated_at) VALUES(?,?,'',NULL,?,'main',4000000000,4000000000)",
        [`github_garden_${index}`, `GitHub garden ${index}`, address],
      );
    return {
      read: (sql) => ({
        accounts: sql.all(
          "SELECT service,service_name,permission,state,connector_id,sealed_login,checked_at FROM connection_accounts WHERE service='github'",
        ),
        repositories: sql.all(
          "SELECT repository_url,ticket_use,github_account_id FROM project_repositories WHERE project_id LIKE 'github_garden_%' ORDER BY project_id",
        ),
        private_repositories: sql.all('SELECT * FROM private_github_repositories'),
      }),
      expected: {
        accounts: has_address
          ? [
              {
                service: 'github',
                service_name: 'GitHub',
                permission: 'none',
                state: 'signed_out',
                connector_id: null,
                sealed_login: null,
                checked_at: null,
              },
            ]
          : [],
        repositories: has_address
          ? addresses.map(([, repository_url]) => ({
              repository_url,
              ticket_use: 'main',
              github_account_id: null,
            }))
          : [],
        private_repositories: [],
      },
    };
  },
  ts_20270215_cloud_computers(tx) {
    // Older releases have this table under its earlier name, and their own checks cover the rename.
    const has_presence = tx.get("SELECT 1 FROM sqlite_schema WHERE name='machine_presence'");
    if (has_presence) {
      tx.run(
        "INSERT INTO machines(machine_id,name,icon,color,is_home) VALUES('awake','Awake','laptop','jade',0)",
      );
      tx.run("INSERT INTO machine_presence(machine_id,last_lease_at_ms) VALUES('awake',5)");
    }
    return {
      read: (sql) => ({
        presence: sql.all(
          "SELECT last_lease_at_ms,asleep_since_ms FROM machine_presence WHERE machine_id='awake'",
        ),
        boxes: sql.all('SELECT * FROM cloud_computers'),
        on: sql.all('SELECT * FROM cloud_switch'),
      }),
      expected: {
        presence: has_presence ? [{ last_lease_at_ms: 5, asleep_since_ms: null }] : [],
        boxes: [],
        on: [],
      },
    };
  },
  ts_20270215_private_texts() {
    return {
      read: (sql) => sql.get('SELECT count(*) AS texts FROM connection_private_texts'),
      expected: { texts: 0 },
    };
  },
  ts_20270216_agent_sign_in_machines() {
    // Each machine from before the update keeps its own sign-ins.
    return {
      read: (sql) => sql.get('SELECT count(*) AS machines FROM agent_sign_in_machines'),
      expected: { machines: 0 },
    };
  },
  ts_20270216_check_waits(tx) {
    // A schedule wake that waits is still there, in its place, and nobody waits for checks yet.
    const has_shape = !!tx.get("SELECT 1 FROM sqlite_schema WHERE name='manager_schedules'");
    const wake = {
      need_key: 'schedule_wake:moss',
      kind: 'schedule_wake',
      recipient_kind: 'chief',
      recipient_id: 'chief',
      summary: 'Water the moss.',
      state: 'open',
      not_before: 30,
      created_at: 10,
      updated_at: 20,
    };
    const columns = Object.keys(wake).join(',');
    if (has_shape)
      tx.run(
        `INSERT INTO needs(${columns}) VALUES(${columns.replace(/\w+/g, '?')})`,
        Object.values(wake),
      );
    return {
      read: (sql) => ({
        wakes: sql.all(`SELECT ${columns} FROM needs WHERE need_key='schedule_wake:moss'`),
        waits: sql.all('SELECT * FROM check_waits'),
      }),
      expected: { wakes: has_shape ? [wake] : [], waits: [] },
    };
  },
  ts_20270216_watch_scripts(tx) {
    // A notice that waits, and one that is on its way, go on after the update as they were.
    const columns =
      'need_key,kind,ticket_id,recipient_kind,recipient_id,summary,state,submission_id,not_before,created_at,updated_at,turn_stop_origin';
    const has_shape = !!tx.get(
      "SELECT 1 FROM pragma_table_info('needs') WHERE name='turn_stop_origin'",
    );
    const needs = [
      ['error_alert:t_moss:1:worker', 'open', null, 40],
      ['error_alert:t_moss:2:worker', 'in_flight', 'notice_moss', null],
    ].map(([key, state, submission, wait]) => ({
      need_key: key,
      kind: 'error_alert',
      ticket_id: 't_moss',
      recipient_kind: 'ticket',
      recipient_id: 't_moss',
      summary: 'Moss waits.',
      state,
      submission_id: submission,
      not_before: wait,
      created_at: 10,
      updated_at: 20,
      turn_stop_origin: null,
    }));
    for (const need of has_shape ? needs : [])
      tx.run(
        `INSERT INTO needs(${columns}) VALUES(${columns.replace(/\w+/g, '?')})`,
        Object.values(need) as (string | number | null)[],
      );
    return {
      read: (sql) => ({
        needs: sql.all(`SELECT ${columns} FROM needs WHERE ticket_id='t_moss' ORDER BY rowid`),
        scripts: sql.get('SELECT count(*) AS count FROM watch_scripts'),
      }),
      expected: { needs: has_shape ? needs : [], scripts: { count: 0 } },
    };
  },
  ts_20270217_connection_copies() {
    // No machine has a copy before this release.
    return {
      read: (sql) => sql.all('SELECT * FROM connection_copies'),
      expected: [],
    };
  },
  ts_20270217_ticket_machine_index(tx) {
    // The index is new and every Ticket survives. A search by machine does not read each Ticket.
    const tickets = (sql: ReadSql) => sql.all('SELECT id,title,stage FROM tickets ORDER BY id');
    const before = tickets(tx);
    return {
      read: (sql) => ({
        tickets: tickets(sql),
        plan: sql
          .all<{ detail: string }>('EXPLAIN QUERY PLAN SELECT id FROM tickets WHERE machine_id=?', [
            'awake',
          ])
          .map((row) => row.detail),
      }),
      expected: {
        tickets: before,
        plan: ['SEARCH tickets USING INDEX idx_tickets_machine_id (machine_id=?)'],
      },
    };
  },
  // The new tables start empty. No older home could choose what the memory reads.
  ts_20270215_memory_sources() {
    const count = (sql: ReadSql, table: string) =>
      sql.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n;
    return {
      read: (sql) => [count(sql, 'memory_source_accounts'), count(sql, 'memory_source_links')],
      expected: [0, 0],
    };
  },
  ts_20270219_phone_message_keys(tx) {
    // A registered phone keeps its token and its card, and stays on the direct way.
    const has = (table: string) => !!tx.get('SELECT 1 FROM sqlite_schema WHERE name=?', [table]);
    if (!has('notification_live_activities')) return { read: () => null, expected: null };
    tx.run(`INSERT INTO notification_apns_devices
      (device_id,owner_id,device_token,bundle_id,environment,registration_version,created_at,updated_at)
      VALUES('sorrel-phone','owner','50e1','app.example','production',2,10,20)`);
    tx.run(`INSERT INTO notification_live_activities(device_id,push_to_start_token,update_token,updated_at)
      VALUES('sorrel-phone','50e2','50e3',20)`);
    return {
      read: (sql) =>
        sql.get(
          `SELECT device_token,registration_version,message_key,push_to_start_token,update_token,next_attempt_at
          FROM notification_apns_devices JOIN notification_live_activities USING(device_id)
          WHERE device_id='sorrel-phone'`,
        ),
      expected: {
        device_token: '50e1',
        registration_version: 2,
        message_key: null,
        push_to_start_token: '50e2',
        update_token: '50e3',
        next_attempt_at: null,
      },
    };
  },
  ts_20270219_agent_access(tx) {
    // The switch for all stays as it was, and nobody chose for a program. The older releases have no
    // switch yet.
    if (tx.get("SELECT 1 FROM sqlite_schema WHERE name='dangerous_mode'"))
      tx.run('INSERT OR REPLACE INTO dangerous_mode(id,enabled,changed_at) VALUES(1,1,7)');
    const before = tx.get("SELECT 1 FROM sqlite_schema WHERE name='dangerous_mode'")
      ? { enabled: true, changed_at: 7 }
      : { enabled: false, changed_at: null };
    return {
      read: (sql) => ({
        dangerous_mode: read_dangerous_mode(sql),
        chosen: sql.all('SELECT * FROM agent_access'),
        writers: sql.get(
          "SELECT group_concat(name) AS columns FROM pragma_table_info('file_writers')",
        ),
      }),
      expected: {
        dangerous_mode: before,
        chosen: [],
        writers: { columns: 'folder,content_id,byte_count,writer' },
      },
    };
  },
  ts_20270223_schedule_controls(tx) {
    // A home can upgrade across several steps at once, before these tables exist.
    const exists = (name: string) => tx.get('SELECT 1 FROM sqlite_schema WHERE name=?', [name]);
    const note = !!exists('manager_schedules');
    const script = !!exists('watch_scripts');
    if (note)
      tx.run(`INSERT INTO manager_schedules (id,actor_kind,actor_id,name,timing,note,next_at) VALUES
      ('morning-note','chief','chief','Morning','{"zone":"UTC","times":["09:00"],"repeat":{"daily":true}}','Review the proofs',91)`);
    if (script)
      tx.run(`INSERT INTO watch_scripts (id,actor_kind,actor_id,name,text,every_seconds,off_by,memory,created_at)
      VALUES ('order-mail','chief','chief','Order mail','export default async () => ({})',300,'owner','{"seen":9}',10)`);
    return {
      read: (sql) => ({
        note: sql.all(
          "SELECT note,next_at,paused_by FROM manager_schedules WHERE id='morning-note'",
        ),
        watch: sql.all(
          "SELECT off_by,memory,every_seconds,timing,completed_at,last_usage,timer_revision FROM watch_scripts WHERE id='order-mail'",
        ),
        changed: sql.all(
          'SELECT id FROM measure_sources WHERE paused_by_user<>0 OR schedule_from IS NOT NULL',
        ),
      }),
      expected: {
        note: note ? [{ note: 'Review the proofs', next_at: 91, paused_by: null }] : [],
        watch: script
          ? [
              {
                off_by: 'owner',
                memory: '{"seen":9}',
                every_seconds: 300,
                timing: null,
                completed_at: null,
                last_usage: null,
                timer_revision: 0,
              },
            ]
          : [],
        changed: [],
      },
    };
  },
  ts_20270222_button_presses() {
    // No release before this one has buttons, so no press waits for its answer.
    return {
      read: (sql) => sql.get('SELECT count(*) AS presses FROM button_presses'),
      expected: { presses: 0 },
    };
  },
  ts_20270224_ticket_reviewers_index(tx) {
    // The index is new and every Ticket survives. A search by reviewer opens no Ticket.
    const tickets = (sql: ReadSql) => sql.all('SELECT id,title,stage FROM tickets ORDER BY id');
    const before = tickets(tx);
    return {
      read: (sql) => ({
        tickets: tickets(sql),
        plan: sql
          .all<{ detail: string }>(
            'EXPLAIN QUERY PLAN SELECT id FROM tickets INDEXED BY idx_tickets_reviewers WHERE instr(stage_reviewers,?)',
            ['manager'],
          )
          .map((row) => row.detail),
      }),
      expected: {
        tickets: before,
        plan: ['SCAN tickets USING COVERING INDEX idx_tickets_reviewers'],
      },
    };
  },
  ts_20270228_conversation_machine_index() {
    // The programs of a machine come from the index alone, without a read of the conversations.
    return {
      read: (sql) =>
        sql
          .all<{ detail: string }>(
            'EXPLAIN QUERY PLAN SELECT DISTINCT backend_key FROM conversations WHERE machine_id = ?',
            ['machine'],
          )
          .map((row) => row.detail),
      expected: [
        'SEARCH conversations USING COVERING INDEX idx_conversations_machine_program (machine_id=?)',
      ],
    };
  },
  ts_20270318_hot_partial_indexes() {
    // Hot partial and secondary indexes keep queries off full-table scans without changing data.
    const plan = (sql: ReadSql, query: string, params: readonly (string | number)[] = []) =>
      sql.all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, [...params]).map((r) => r.detail);
    return {
      read: (sql) => ({
        executor_start: plan(
          sql,
          "SELECT command_json FROM executor_commands WHERE child_id=? AND operation='start' ORDER BY command_sequence DESC LIMIT 1",
          ['child'],
        ),
        messages_open: plan(
          sql,
          "SELECT DISTINCT conversation_id FROM messages WHERE state IN ('waiting','sending','uncertain') AND state='waiting' AND queue_order IS NOT NULL",
        ),
        messages_waiting_unassigned: plan(
          sql,
          "SELECT DISTINCT recipient_kind AS kind,recipient_id AS id FROM messages WHERE state='waiting' AND conversation_id IS NULL AND recipient_kind IN ('ticket','manager')",
        ),
        watch_scripts_waiting_test: plan(
          sql,
          "SELECT * FROM watch_scripts WHERE test IS NOT NULL AND json_extract(test,'$.state')='waiting' ORDER BY json_extract(test,'$.asked_at'),id",
        ),
        notification_attention_edges_undecided: plan(
          sql,
          "SELECT subject_kind, subject_id FROM notification_attention_edges d WHERE decided=0 AND subject_kind IN ('ticket','manager')",
        ),
        conversation_message_pages_message: plan(
          sql,
          'SELECT sequence,place,answers FROM conversation_message_pages WHERE message_id=? ORDER BY sequence,place',
          ['msg'],
        ),
        ticket_step_attempts_ticket: plan(
          sql,
          "SELECT MAX(c.attempt_id) FROM ticket_step_attempts c WHERE c.ticket_id=? AND c.state='closed'",
          ['ticket'],
        ),
      }),
      expected: {
        executor_start: [
          'SEARCH executor_commands USING INDEX executor_commands_child_start (child_id=?)',
        ],
        messages_open: ['SCAN messages USING COVERING INDEX messages_open'],
        messages_waiting_unassigned: [
          'SEARCH messages USING INDEX messages_waiting_unassigned (recipient_kind=?)',
        ],
        watch_scripts_waiting_test: [
          'SCAN watch_scripts USING INDEX watch_scripts_waiting_test',
          'USE TEMP B-TREE FOR ORDER BY',
        ],
        notification_attention_edges_undecided: [
          'SEARCH d USING INDEX notification_attention_edges_undecided (subject_kind=?)',
        ],
        conversation_message_pages_message: [
          'SEARCH conversation_message_pages USING INDEX conversation_message_pages_message (message_id=?)',
        ],
        ticket_step_attempts_ticket: [
          'SEARCH c USING INDEX ticket_step_attempts_ticket (ticket_id=?)',
        ],
      },
    };
  },
  ts_20270319_things() {
    // The tables are new and start empty. The tables of Tickets and of other parts stay as they are.
    return {
      read: (sql) => ({
        acts: sql.all('SELECT * FROM thing_acts'),
        lines: sql.all('SELECT * FROM thing_lines'),
        leads_to: sql.all('SELECT * FROM thing_state'),
      }),
      expected: { acts: [], lines: [], leads_to: [] },
    };
  },
  ts_20270320_notebook_pages() {
    // A new home gets the same rows from `seed_first_labels`.
    const fresh = {
      labels: [
        ['Person', 'person', ['Email', 'Phone', 'City', 'Birthday']],
        ['Company', 'building', ['Email', 'Phone', 'City']],
      ],
      pages: [],
    };
    return {
      read: (sql) => ({
        labels: sql
          .all<{ name: string; icon: string; facts: string }>(
            'SELECT name,icon,facts FROM notebook_labels ORDER BY number',
          )
          .map(({ name, icon, facts }) => [
            name,
            icon,
            (JSON.parse(facts) as string[]).map(
              (id) =>
                sql.get<{ name: string }>('SELECT name FROM notebook_fields WHERE field_id=?', [id])
                  ?.name,
            ),
          ]),
        pages: sql.all('SELECT * FROM notebook_pages'),
      }),
      expected: fresh,
    };
  },
  ts_20270321_notebook_lists() {
    // Each label that stands there gets its facts as columns, and one table to look at.
    return {
      read: (sql) => ({
        lists: sql.all('SELECT * FROM notebook_lists'),
        rows: sql.all('SELECT * FROM notebook_rows'),
        links: sql.all('SELECT * FROM notebook_links'),
        columns: sql
          .all<{ column: string }>(
            `SELECT l.name||': '||f.name AS column FROM notebook_columns c
              JOIN notebook_labels l ON l.label_id=c.source_id
              JOIN notebook_fields f ON f.field_id=c.field_id ORDER BY l.number,c.place`,
          )
          .map(({ column }) => column),
        views: sql
          .all<{ view: string }>(
            `SELECT l.name||': '||v.name AS view FROM notebook_views v
              JOIN notebook_labels l ON l.label_id=v.source_id ORDER BY l.number`,
          )
          .map(({ view }) => view),
      }),
      expected: {
        lists: [],
        rows: [],
        links: [],
        columns: [
          'Person: Email',
          'Person: Phone',
          'Person: City',
          'Person: Birthday',
          'Company: Email',
          'Company: Phone',
          'Company: City',
        ],
        views: ['Person: Table', 'Company: Table'],
      },
    };
  },
  ts_20270306_chief_changes(tx) {
    // A script that the User turned off stays off by the User.
    if (tx.get("SELECT 1 FROM sqlite_schema WHERE name='watch_scripts'"))
      tx.run(`INSERT INTO watch_scripts (id,actor_kind,actor_id,name,text,every_seconds,off_by,off_at,memory,created_at)
        VALUES ('off-by-user','chief','chief','Pears','x',300,'owner',7,'{}',1)`);
    const read = (sql: ReadSql) => ({
      scripts: sql.get('SELECT 1 FROM sqlite_schema WHERE name=?', ['watch_scripts'])
        ? sql.all("SELECT off_by,off_at FROM watch_scripts WHERE id='off-by-user'")
        : [],
    });
    const before = read(tx);
    return {
      read: (sql) => ({
        ...read(sql),
        changes: sql.get<{ changes: number }>('SELECT count(*) AS changes FROM chief_changes')!
          .changes,
      }),
      expected: { ...before, changes: 0 },
    };
  },
  ts_20270305_old_copies() {
    // Nobody turned an old copy on before the update.
    return {
      read: (sql) =>
        sql.get('SELECT count(*) AS on_again FROM connection_accounts WHERE old_copies_on'),
      expected: { on_again: 0 },
    };
  },
  ts_20270304_skill_index(tx) {
    const present = !!tx.get("SELECT 1 FROM sqlite_schema WHERE name='personal_skills'");
    const text = '---\nname: pear\ndescription: Check fruit\n---\nWeigh it.';
    const files = [{ path: 'note', content: 'QQ==', executable: false }];
    if (present)
      tx.run(
        "INSERT INTO personal_skills(name,source_text,files,computer,source_machine) VALUES ('pear',?,?,'Desk','source')",
        [text, JSON.stringify(files)],
      );
    const digest = createHash('sha256')
      .update(JSON.stringify({ skill_name: 'pear', source_text: text, personal: true, files }))
      .digest('hex');
    return {
      read: (sql) => sql.all("SELECT digest,paths FROM personal_skill_index WHERE name='pear'"),
      expected: present ? [{ digest, paths: '["note"]' }] : [],
    };
  },
  ts_20270303_tool_results() {
    return {
      read: (sql) =>
        sql.get(
          'SELECT count(*) AS results, (SELECT count(*) FROM tool_result_progress) AS progress FROM conversation_tool_results',
        ),
      expected: { results: 0, progress: 0 },
    };
  },
  ts_20270302_personal_skills() {
    return {
      read: (sql) => sql.get('SELECT count(*) AS skills FROM personal_skills'),
      expected: { skills: 0 },
    };
  },
  ts_20270301_memory_imports() {
    return {
      read: (sql) => sql.get('SELECT count(*) AS loads FROM memory_imports'),
      expected: { loads: 0 },
    };
  },
  ts_20270227_working_text() {
    // Nobody learned a text before the update.
    return {
      read: (sql) => sql.get('SELECT count(*) AS texts FROM working_text'),
      expected: { texts: 0 },
    };
  },
  ts_20270226_wrapped_months() {
    // No release before this one makes a page, so each month is still open.
    return {
      read: (sql) => sql.get('SELECT count(*) AS months FROM wrapped_months'),
      expected: { months: 0 },
    };
  },
  ts_20270225_finished_messages(tx) {
    // The messages that the User read before the update stay read, and no other one becomes read.
    tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,owner_read_through_sequence,created_at)
      VALUES('pear-tree','codex','garden','full',5,3,1)`);
    return {
      read: (sql) =>
        sql.get(
          "SELECT owner_read_through_sequence AS mark,owner_finished_sequences AS finished FROM conversations WHERE conversation_id='pear-tree'",
        ),
      expected: { mark: 3, finished: '[]' },
    };
  },
  ts_20270220_command_approvals(tx) {
    // Each command of the home is allowed, and an approved script of a connected account stays so.
    const command = { text: 'npm test', secret_names: ['b', 'a'] };
    const after_fail = [{ label: 'Clean', command: { text: 'npm run clean' } }];
    const workflow = JSON.stringify({ stages: [{ label: 'Checks', command, after_fail }] });
    const types = !!tx.get("SELECT 1 FROM sqlite_schema WHERE name='worker_types'");
    if (types)
      tx.run('INSERT INTO worker_types VALUES(?,999,?,1)', ['approved-commands', workflow]);
    const accounts = !!tx.get(
      "SELECT 1 FROM sqlite_schema WHERE name='connection_script_approvals'",
    );
    if (accounts) {
      tx.run(
        `INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at)
          VALUES('approved','mail','Mail','mail','oauth','changes','active',1,1)`,
      );
      tx.run(
        "INSERT INTO connection_script_approvals VALUES('kept','approved',0,'/a.mjs','a.mjs','abc','everything',5)",
      );
    }
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    return {
      read: (sql) => ({
        type: sql.all(
          "SELECT sha256,name,state FROM command_approvals WHERE owner_id='approved-commands' ORDER BY name",
        ),
        script: sql.get(
          "SELECT kind,owner_id,sha256,state,covers,changed_at FROM command_approvals WHERE approval_id='kept'",
        ),
      }),
      expected: {
        type: types
          ? [
              { sha256: sha('["npm test",["a","b"]]'), name: 'Checks', state: 'allowed' },
              { sha256: sha('["npm run clean",[]]'), name: 'Clean', state: 'allowed' },
            ]
          : [],
        script: accounts
          ? {
              kind: 'service_script',
              owner_id: '/a.mjs',
              sha256: 'abc',
              state: 'allowed',
              covers: 'everything',
              changed_at: 5,
            }
          : undefined,
      },
    };
  },
};

function pending(revision: string) {
  return select_schema_steps(SCHEMA_STEPS, revision, application_schema_seed.alembicRevision);
}

export function require_upgrade_assertions(main: string) {
  const missing = pending(main).filter((step) => !Object.hasOwn(assertions, step.revision));
  assert(
    !missing.length,
    'Add before-and-after checks in upgrade_assertions.ts for ' +
      missing.map((step) => step.revision).join(', '),
  );
}

export function prepare_assertions(tx: TransactionSql, revision: string) {
  // These checks take a snapshot of all attempts or Tickets after the other fixtures insert theirs.
  const snapshot = (step: { revision: string }) =>
    Number(
      [
        'ts_20270112_command_runs',
        'ts_20270217_ticket_machine_index',
        'ts_20270224_ticket_reviewers_index',
      ].includes(step.revision),
    );
  const checks = pending(revision)
    .filter((step) => Object.hasOwn(assertions, step.revision))
    .sort((a, b) => snapshot(a) - snapshot(b))
    .map((step) => ({ revision: step.revision, check: assertions[step.revision](tx) }));
  return (sql: ReadSql) => {
    for (const { revision, check } of checks) {
      assert.deepEqual(check.read(sql), check.expected, revision);
    }
  };
}
