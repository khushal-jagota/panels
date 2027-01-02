import { afterEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { application_schema_seed } from '../core/database/admission.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { createDatabaseFromSeed } from '../core/database/index.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import {
  conversations_with_messages_to_deliver,
  conversations_with_queues,
  conversations_with_unsettled_messages,
} from '../message_delivery/data/messages.ts';
import { waiting_tests } from '../watches/data.ts';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function open_seeded_db(): Database {
  const dir = mkdtempSync(join(tmpdir(), 'panels-hot-indexes-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const db = createDatabaseFromSeed(join(dir, 'app.sqlite3'), application_schema_seed, () => {});
  cleanups.push(() => db.close());
  return db;
}

function explain(sql: ReadSql, query: string, params: readonly (string | number)[] = []): string[] {
  return sql
    .all<{ detail: string }>(`EXPLAIN QUERY PLAN ${query}`, [...params])
    .map((r) => r.detail);
}

describe('ts_20270318_hot_partial_indexes', () => {
  test('EXPLAIN QUERY PLAN selects all 7 partial and secondary indexes', () => {
    const db = open_seeded_db();
    db.read((sql) => {
      // 1. executor_commands_child_start
      expect(
        explain(
          sql,
          "SELECT command_json FROM executor_commands WHERE child_id=? AND operation='start' ORDER BY command_sequence DESC LIMIT 1",
          ['child-1'],
        ),
      ).toEqual([
        'SEARCH executor_commands USING INDEX executor_commands_child_start (child_id=?)',
      ]);

      // 2. messages_open (all 4 hot queries)
      expect(
        explain(
          sql,
          "SELECT DISTINCT conversation_id FROM messages WHERE state IN ('waiting','sending','uncertain') AND state='waiting' AND queue_order IS NOT NULL",
        ),
      ).toEqual(['SCAN messages USING COVERING INDEX messages_open']);

      expect(
        explain(
          sql,
          "SELECT DISTINCT conversation_id FROM messages WHERE conversation_id IS NOT NULL AND state IN ('waiting','sending','uncertain')",
        ),
      ).toEqual(['SEARCH messages USING COVERING INDEX messages_open (conversation_id>?)']);

      expect(
        explain(
          sql,
          "SELECT DISTINCT conversation_id FROM messages WHERE conversation_id IS NOT NULL AND state IN ('waiting','sending','uncertain') AND state='waiting' AND queue_order IS NOT NULL AND json_extract(payload,'$.stop_unconfirmed') IS NULL",
        ),
      ).toEqual(['SEARCH messages USING INDEX messages_open (conversation_id>?)']);

      expect(
        explain(
          sql,
          "SELECT * FROM messages WHERE conversation_id IS NOT NULL AND state IN ('waiting','sending','uncertain') ORDER BY +message_order",
        ),
      ).toEqual([
        'SEARCH messages USING INDEX messages_open (conversation_id>?)',
        'USE TEMP B-TREE FOR ORDER BY',
      ]);

      // 3. messages_waiting_unassigned
      expect(
        explain(
          sql,
          "SELECT DISTINCT recipient_kind AS kind,recipient_id AS id FROM messages WHERE state='waiting' AND conversation_id IS NULL AND recipient_kind IN ('ticket','manager')",
        ),
      ).toEqual(['SEARCH messages USING INDEX messages_waiting_unassigned (recipient_kind=?)']);

      // 4. watch_scripts_waiting_test
      expect(
        explain(
          sql,
          "SELECT * FROM watch_scripts WHERE test IS NOT NULL AND json_extract(test,'$.state')='waiting' ORDER BY json_extract(test,'$.asked_at'),id",
        ),
      ).toEqual([
        'SCAN watch_scripts USING INDEX watch_scripts_waiting_test',
        'USE TEMP B-TREE FOR ORDER BY',
      ]);

      // 5. notification_attention_edges_undecided
      expect(
        explain(
          sql,
          "SELECT subject_kind, subject_id FROM notification_attention_edges d WHERE decided=0 AND subject_kind IN ('ticket','manager')",
        ),
      ).toEqual(['SEARCH d USING INDEX notification_attention_edges_undecided (subject_kind=?)']);

      // 6. conversation_message_pages_message
      expect(
        explain(
          sql,
          'SELECT sequence,place,answers FROM conversation_message_pages WHERE message_id=? ORDER BY sequence,place',
          ['msg-1'],
        ),
      ).toEqual([
        'SEARCH conversation_message_pages USING INDEX conversation_message_pages_message (message_id=?)',
      ]);

      expect(
        explain(
          sql,
          'UPDATE conversation_message_pages SET answers=NULL,message_id=NULL WHERE message_id=?',
          ['msg-1'],
        ),
      ).toEqual([
        'SEARCH conversation_message_pages USING INDEX conversation_message_pages_message (message_id=?)',
      ]);

      // 7. ticket_step_attempts_ticket
      expect(
        explain(
          sql,
          "SELECT MAX(c.attempt_id) FROM ticket_step_attempts c WHERE c.ticket_id=? AND c.state='closed'",
          ['t-1'],
        ),
      ).toEqual(['SEARCH c USING INDEX ticket_step_attempts_ticket (ticket_id=?)']);

      expect(
        explain(
          sql,
          "SELECT attempt_id FROM ticket_step_attempts WHERE ticket_id=? AND decision_notes!='[]' ORDER BY attempt_id DESC LIMIT 1",
          ['t-1'],
        ),
      ).toEqual([
        'SEARCH ticket_step_attempts USING INDEX ticket_step_attempts_ticket (ticket_id=?)',
      ]);
    });
  });

  test('functional correctness of all indexed queries', () => {
    const db = open_seeded_db();

    db.write((tx) => {
      // Seed machine, project, ticket, conversation, conversation_events
      tx.run(
        `INSERT OR IGNORE INTO machines(machine_id,name,icon,color,is_home)
         VALUES(?,'Home','desktop','blue',1)`,
        [HOME_MACHINE_ID],
      );
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,created_at,machine_id)
         VALUES('c1','codex','/tmp','full',2,1,?),('c2','codex','/tmp','full',1,1,?),('c3','codex','/tmp','full',1,1,?)`,
        [HOME_MACHINE_ID, HOME_MACHINE_ID, HOME_MACHINE_ID],
      );
      tx.run(
        `INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at)
         VALUES('c1',1,'agent_message','{}',1),('c1',2,'agent_message','{}',2)`,
      );
      tx.run(
        `INSERT INTO tickets(id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json)
         VALUES('t1','T1','codex','needs_brief','none','{}',1,1,'{}'),
               ('t2','T2','codex','needs_brief','none','{}',1,1,'{}')`,
      );

      // 1. executor_commands
      tx.run(
        `INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,child_id,command_json,state,created_at_ms,machine_id)
         VALUES('cmd1','inc1','start','c1','child-a','{"seq":1}','finished',100,?),
               ('cmd2','inc1','write_prompt','c1','child-a','{"seq":2}','finished',200,?),
               ('cmd3','inc1','start','c1','child-a','{"seq":3}','finished',300,?),
               ('cmd4','inc1','start','c2','child-b','{"seq":4}','finished',400,?)`,
        [HOME_MACHINE_ID, HOME_MACHINE_ID, HOME_MACHINE_ID, HOME_MACHINE_ID],
      );

      // 2 & 3. messages (waiting queued, waiting unconfirmed, sending, uncertain, delivered, unassigned)
      tx.run(
        `INSERT INTO messages(message_id,conversation_id,recipient_kind,recipient_id,target,state,queue_order,attempt_id,payload)
         VALUES
           ('m1','c1','conversation','c1','{}','waiting',1,'a1','{"text":"go"}'),
           ('m2','c2','conversation','c2','{}','waiting',1,'a2','{"text":"hold","stop_unconfirmed":true}'),
           ('m3','c3','conversation','c3','{}','sending',NULL,'a3','{"text":"sending"}'),
           ('m4','c3','conversation','c3','{}','uncertain',NULL,'a4','{"text":"uncertain"}'),
           ('m5','c1','conversation','c1','{}','delivered',NULL,'a5','{"text":"done"}'),
           ('m6',NULL,'ticket','t1','{}','waiting',NULL,'a6','{"text":"unassigned-ticket"}'),
           ('m7',NULL,'chief','chief','{}','waiting',NULL,'a7','{"text":"unassigned-chief"}'),
           ('m8',NULL,'ticket','t2','{}','delivered',NULL,'a8','{"text":"settled-unassigned"}')`,
      );

      // 4. watch_scripts
      tx.run(
        `INSERT INTO watch_scripts(id,actor_kind,actor_id,name,text,every_seconds,created_at,test)
         VALUES
           ('w1','chief','chief','NullTest','x',60,1,NULL),
           ('w2','chief','chief','WaitLate','x',60,1,'{"state":"waiting","id":"t2","asked_at":200,"memory":null}'),
           ('w3','chief','chief','WaitEarly','x',60,1,'{"state":"waiting","id":"t3","asked_at":100,"memory":null}'),
           ('w4','chief','chief','Running','x',60,1,'{"state":"running","id":"t4","asked_at":50,"memory":null}'),
           ('w5','chief','chief','Passed','x',60,1,'{"state":"passed","id":"t5","asked_at":10,"memory":null}')`,
      );

      // 5. notification_attention_edges
      tx.run(
        `INSERT INTO notification_attention_edges(subject_kind,subject_id,notification_type,generation,occurred_at,decided)
         VALUES
           ('ticket','t1','awaiting_approval',1,100,0),
           ('ticket','t2','awaiting_approval',1,200,1),
           ('manager','m1','awaiting_reply',1,150,0),
           ('agent','a1','errored',1,50,0)`,
      );

      // 6. conversation_message_pages
      tx.run(
        `INSERT INTO conversation_message_pages(conversation_id,sequence,place,answers,message_id)
         VALUES
           ('c1',1,0,NULL,NULL),
           ('c1',1,1,'{"a":1}','msg-target'),
           ('c1',2,0,'{"a":2}','msg-target'),
           ('c1',2,1,'{"a":3}','msg-other')`,
      );

      // 7. ticket_step_attempts
      tx.run(
        `INSERT INTO ticket_step_attempts(ticket_id,stage,state,opened_at,updated_at,decision_notes)
         VALUES
           ('t1','needs_brief','closed',1,2,'[]'),
           ('t1','needs_brief','closed',3,4,'[{"text":"note-1"}]'),
           ('t1','needs_brief','active',5,6,'[]'),
           ('t2','needs_brief','closed',1,2,'[{"text":"note-2"}]')`,
      );
    });

    db.read((sql) => {
      // 1. executor_commands_child_start
      expect(
        sql.get<{ command_json: string }>(
          "SELECT command_json FROM executor_commands WHERE child_id=? AND operation='start' ORDER BY command_sequence DESC LIMIT 1",
          ['child-a'],
        ),
      ).toEqual({ command_json: '{"seq":3}' });

      // 2. messages_open
      expect(conversations_with_queues(sql).sort()).toEqual(['c1', 'c2']);
      expect(conversations_with_unsettled_messages(sql).sort()).toEqual(['c1', 'c2', 'c3']);
      expect(conversations_with_messages_to_deliver(sql)).toEqual(['c1']);
      expect(
        sql
          .all<{ message_id: string }>(
            "SELECT message_id FROM messages WHERE conversation_id IS NOT NULL AND state IN ('waiting','sending','uncertain') ORDER BY +message_order",
          )
          .map((r) => r.message_id),
      ).toEqual(['m1', 'm2', 'm3', 'm4']);

      // 3. messages_waiting_unassigned
      expect(
        sql.all<{ kind: string; id: string }>(
          "SELECT DISTINCT recipient_kind AS kind,recipient_id AS id FROM messages WHERE state='waiting' AND conversation_id IS NULL AND recipient_kind IN ('ticket','manager')",
        ),
      ).toEqual([{ kind: 'ticket', id: 't1' }]);

      // 4. watch_scripts_waiting_test
      expect(waiting_tests(sql).map((r) => r.id)).toEqual(['w3', 'w2']);

      // 5. notification_attention_edges_undecided
      expect(
        sql.all<{ subject_kind: string; subject_id: string }>(
          "SELECT subject_kind, subject_id FROM notification_attention_edges d WHERE decided=0 AND subject_kind IN ('ticket','manager') ORDER BY occurred_at",
        ),
      ).toEqual([
        { subject_kind: 'ticket', subject_id: 't1' },
        { subject_kind: 'manager', subject_id: 'm1' },
      ]);

      // 6. conversation_message_pages_message
      expect(
        sql.all<{ sequence: number; place: number; answers: string }>(
          'SELECT sequence,place,answers FROM conversation_message_pages WHERE message_id=? ORDER BY sequence,place',
          ['msg-target'],
        ),
      ).toEqual([
        { sequence: 1, place: 1, answers: '{"a":1}' },
        { sequence: 2, place: 0, answers: '{"a":2}' },
      ]);

      // 7. ticket_step_attempts_ticket
      expect(
        sql.get<{ id: number }>(
          "SELECT MAX(c.attempt_id) AS id FROM ticket_step_attempts c WHERE c.ticket_id=? AND c.state='closed'",
          ['t1'],
        ),
      ).toEqual({ id: 2 });
      expect(
        sql.get<{ attempt_id: number }>(
          "SELECT attempt_id FROM ticket_step_attempts WHERE ticket_id=? AND decision_notes!='[]' ORDER BY attempt_id DESC LIMIT 1",
          ['t1'],
        ),
      ).toEqual({ attempt_id: 2 });
    });

    // Verify UPDATE on conversation_message_pages_message
    db.write((tx) => {
      tx.run(
        'UPDATE conversation_message_pages SET answers=NULL,message_id=NULL WHERE message_id=?',
        ['msg-target'],
      );
    });
    db.read((sql) => {
      expect(
        sql.all(
          'SELECT sequence,place,answers FROM conversation_message_pages WHERE message_id=? ORDER BY sequence,place',
          ['msg-target'],
        ),
      ).toEqual([]);
      expect(
        sql.all(
          'SELECT sequence,place,answers FROM conversation_message_pages WHERE message_id=? ORDER BY sequence,place',
          ['msg-other'],
        ),
      ).toEqual([{ sequence: 2, place: 1, answers: '{"a":3}' }]);
    });
  });
});
