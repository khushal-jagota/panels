import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import type {
  Database,
  ReadSql,
  SqlParameters,
  TransactionSql,
} from '../../core/database/contracts.ts';
import { TestClock } from '../../core/clock.ts';
import { fixture } from '../../tests/ticket_fixture.ts';
import { SCHEMA_VERSION } from '../contracts.ts';
import { compact } from '../logic/json.ts';
import { rebuildProjection } from './projection.ts';
import { read_review_queue } from './review_cards.ts';
import { ReviewSkipResources } from '../../review_skips/resource_versions.ts';
import { NotificationLoop } from '../../notifications/runtime.ts';
import { read_review_cards } from '../../notifications/live_activity.ts';
import { shown_card } from '../../notifications/logic/live_activity.ts';
import * as apns_data from '../../notifications/apns_data.ts';
import * as live_activity_data from '../../notifications/live_activity_data.ts';
import { initialize_notifications } from '../../notifications/data.ts';

function countSql<T extends ReadSql>(sql: T, counter: { queries: number }): T {
  return {
    ...sql,
    get(query: string, params?: SqlParameters) {
      counter.queries++;
      return sql.get(query, params);
    },
    all(query: string, params?: SqlParameters) {
      counter.queries++;
      return sql.all(query, params);
    },
    run(query: string, params?: SqlParameters) {
      counter.queries++;
      return (sql as unknown as TransactionSql).run(query, params);
    },
  } as T;
}

function seedReviewDb(db: Database, ticketCount: number, managerAddressCount: number, now: number) {
  db.write((tx) => {
    tx.run("INSERT OR REPLACE INTO navigation_meta VALUES(1,'source',?,?,1)", [
      SCHEMA_VERSION,
      'test-epoch-1',
    ]);
    tx.run(
      "INSERT OR REPLACE INTO navigation_signal_installation(singleton,installation_id,scope,runtime_epoch,sequence) VALUES(1,'inst-1','source','rt-1',1)",
    );
    tx.run("INSERT OR REPLACE INTO navigation_records(kind,id,value) VALUES('chief','chief',?)", [
      compact({ label: 'The Boss', conversation_id: 'conv_chief_0', updated_at: now }),
    ]);
    for (let m = 0; m < Math.max(5, managerAddressCount); m++) {
      const mId = `m_${String(m).padStart(3, '0')}`;
      tx.run("INSERT OR REPLACE INTO navigation_records(kind,id,value) VALUES('manager',?,?)", [
        mId,
        compact({
          title: `Manager ${m}`,
          recap: `Manager recap ${m}`,
          project_id: 'project_other',
          conversation_id: `conv_mgr_${m}`,
          settled: false,
          archived_at: null,
          sidebar_position: m,
          updated_at: now - m,
        }),
      ]);
    }
    for (let i = 0; i < ticketCount; i++) {
      const tId = `t_${String(i).padStart(4, '0')}`;
      const mId = `m_${String(i % 5).padStart(3, '0')}`;
      const convId = `conv_t_${String(i).padStart(4, '0')}`;
      const addrId = `addr_t_${String(i).padStart(4, '0')}`;
      const hasUnread = i % 2 === 0;
      const hasAsk = i % 3 === 0;
      const hasProposal = i % 2 === 1 || !hasUnread;
      tx.run("INSERT OR REPLACE INTO navigation_records(kind,id,value) VALUES('ticket',?,?)", [
        tId,
        compact({
          title: `Ticket ${i}`,
          recap: `Recap ${i}`,
          stage: 'plan',
          stage_ownership: 'user',
          ticket_status: hasProposal ? 'awaiting_approval' : 'active',
          terminal: false,
          is_backlogged: false,
          manager_kind: 'manager',
          manager_id: mId,
          project_id: 'project_other',
          conversation_id: convId,
          created_at: now - 10000 - i,
          updated_at: now - i,
          ceiling_holder: { kind: 'owner', id: 'owner' },
          gating_field: hasProposal ? 'plan' : null,
          proposal_field: hasProposal ? 'plan' : null,
          proposal_created_at: hasProposal ? now - 5000 + i : null,
          proposal_id: hasProposal ? i + 1 : null,
        }),
      ]);
      tx.run(
        "INSERT OR REPLACE INTO navigation_records(kind,id,value) VALUES('conversation',?,?)",
        [
          convId,
          compact({
            attention: {
              current: {
                activity: 'idle',
                signal: { working: false, message_for_owner: hasUnread },
                awaiting_answer: hasAsk,
              },
              durable: { message_for_owner: hasUnread },
            },
            first_unread_owner_message_at: hasUnread ? now - 4000 + i : null,
            owner_read_through_sequence: 1,
            waiting_messages: hasUnread
              ? [{ sequence: 2, created_at: now - 4000 + i, sent_at_ms: (now - 4000 + i) * 1000 }]
              : [],
            asks_in_review: hasAsk,
            latest_ask_at: hasAsk ? now - 3000 + i : null,
            pending_ask_identity: hasAsk ? `ask_${i}` : null,
            pending_ask: hasAsk ? { kind: 'question', question: `Q ${i}?` } : null,
            waiting_asks: hasAsk
              ? [
                  {
                    identity: `ask_${i}`,
                    kind: 'question',
                    request_id: `req_${i}`,
                    created_at: now - 3000 + i,
                    body: { kind: 'question', question: `Q ${i}?` },
                    also_waiting: [],
                  },
                ]
              : [],
          }),
        ],
      );
      tx.run("INSERT OR REPLACE INTO navigation_records(kind,id,value) VALUES('address',?,?)", [
        addrId,
        compact({
          owner_kind: 'ticket',
          owner_id: tId,
          parent_kind: 'manager',
          parent_id: mId,
          conversation_id: convId,
          current: true,
        }),
      ]);
    }
    for (let i = 0; i < managerAddressCount; i++) {
      const isChief = i === 0;
      const ownerKind = isChief ? 'chief' : 'manager';
      const ownerId = isChief ? 'chief' : `m_${String(i).padStart(3, '0')}`;
      const convId = isChief ? 'conv_chief_0' : `conv_mgr_${i}`;
      const addrId = `addr_sup_${String(i).padStart(4, '0')}`;
      tx.run(
        "INSERT OR REPLACE INTO navigation_records(kind,id,value) VALUES('conversation',?,?)",
        [
          convId,
          compact({
            attention: {
              current: {
                activity: 'idle',
                signal: { working: false, message_for_owner: true },
                awaiting_answer: false,
              },
              durable: { message_for_owner: true },
            },
            first_unread_owner_message_at: now - 2000 + i,
            owner_read_through_sequence: 0,
            waiting_messages: [
              { sequence: 1, created_at: now - 2000 + i, sent_at_ms: (now - 2000 + i) * 1000 },
            ],
            asks_in_review: false,
            waiting_asks: [],
          }),
        ],
      );
      tx.run("INSERT OR REPLACE INTO navigation_records(kind,id,value) VALUES('address',?,?)", [
        addrId,
        compact({
          owner_kind: ownerKind,
          owner_id: ownerId,
          conversation_id: convId,
          current: true,
        }),
      ]);
    }
    tx.run('DELETE FROM navigation_dirty');
    rebuildProjection(tx);
  });
}

describe('batched review queue reads, resource versions, and live activity wakes', () => {
  const fakeReq = { raw: { rawHeaders: [] }, headers: {} } as unknown as FastifyRequest;

  it('batch-loads review queue in O(1) SQL queries independent of queue size', () => {
    const db = fixture();
    const now = 1_750_000_000;
    seedReviewDb(db, 80, 20, now);

    const counter = { queries: 0 };
    const queue = db.read((sql) => read_review_queue(countSql(sql, counter)));

    expect(queue.available).toBe(true);
    expect(queue.entries).toHaveLength(100);
    expect(counter.queries).toBeLessThanOrEqual(16);
    expect(queue.entries.filter((e) => e.kind === 'ticket')).toHaveLength(80);
    expect(queue.entries.filter((e) => e.kind === 'conversation')).toHaveLength(20);
  });

  it('ReviewSkipResources.capture detects every underlying review queue mutation cheaply', () => {
    const db = fixture();
    const now = 1_750_000_000;
    const provider = new ReviewSkipResources();

    // Unavailable before navigation projection exists
    const unprojected = db.read((sql) => provider.capture(sql, fakeReq, '/api/review/queue'))!;
    expect(unprojected.revision).toBe('unavailable');
    expect(db.read((sql) => provider.capture(sql, fakeReq, '/api/review/queue')!.read())).toEqual({
      available: false,
      installation_id: null,
      scope: null,
      counts: null,
      entries: [],
      working_text: null,
      claims: null,
    });

    seedReviewDb(db, 20, 5, now);

    const captureRev = () => {
      const counter = { queries: 0 };
      const snap = db.read((sql) =>
        provider.capture(countSql(sql, counter), fakeReq, '/api/review/queue'),
      )!;
      expect(counter.queries).toBeLessThanOrEqual(10);
      return snap.revision;
    };

    let prev = captureRev();
    expect(prev).not.toBe('unavailable');
    // Stable when nothing changes
    expect(captureRev()).toBe(prev);

    const expectChanges = (mutate: (tx: TransactionSql) => void) => {
      db.write(mutate);
      const next = captureRev();
      expect(next).not.toBe(prev);
      prev = next;
    };

    // 1. Navigation revision bump
    expectChanges((tx) => {
      tx.run('UPDATE navigation_meta SET revision=revision+1 WHERE singleton=1');
      tx.run('UPDATE navigation_view_meta SET revision=revision+1 WHERE singleton=1');
    });

    // 2. Installation change
    expectChanges((tx) => {
      tx.run(
        "UPDATE navigation_signal_installation SET installation_id='inst-2' WHERE singleton=1",
      );
    });

    // 3. review_skips insert and same-millisecond marks_json update
    expectChanges((tx) => {
      tx.run(
        'INSERT INTO review_skips(entry_kind,entry_id,marks_json,skipped_at_ms,whole) VALUES(?,?,?,?,?)',
        ['ticket', 't_0000', '{"proposal":null,"messages":{},"asks":{}}', now * 1000, 1],
      );
    });
    expectChanges((tx) => {
      tx.run(
        "UPDATE review_skips SET marks_json=? WHERE entry_kind='ticket' AND entry_id='t_0000'",
        ['{"proposal":null,"messages":{"conv_t_0000":2},"asks":{}}'],
      );
    });

    // 4. review_places insert & update
    expectChanges((tx) => {
      tx.run(
        'INSERT INTO review_places(entry_kind,entry_id,place,skipped,proposal_id,placed_at_ms) VALUES(?,?,?,?,?,?)',
        ['ticket', 't_0001', 0, 0, 2, (now + 10) * 1000],
      );
    });

    // 5. Chief recap change in managers table (even without a navigation revision bump)
    expectChanges((tx) => {
      tx.run("UPDATE managers SET recap='Updated chief recap' WHERE id='chief'");
      tx.run('DELETE FROM navigation_dirty');
    });

    // 6. working_text change
    expectChanges((tx) => {
      tx.run('INSERT OR REPLACE INTO working_text(id,saved) VALUES(1,?)', [
        JSON.stringify({
          locked: false,
          waiting: { text: 'Be direct', reason: 'initial' },
          waiting_since: now,
          versions: [],
        }),
      ]);
    });

    // 7. waiting_claims change
    expectChanges((tx) => {
      tx.run(
        'INSERT OR REPLACE INTO waiting_claims(only_row,claims,newest,waiting_since,skipped_through) VALUES(1,2,5,?,0)',
        [now],
      );
    });

    // 8. connection_cards pending insert, in-place body update, and leaving pending
    expectChanges((tx) => {
      tx.run(
        'INSERT INTO connection_cards(card_id,conversation_id,requester_kind,requester_id,account_id,body,result,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
        [
          'card_1',
          'conv_t_0000',
          'ticket',
          't_0000',
          null,
          JSON.stringify({ state: 'pending', label: 'v1' }),
          null,
          now,
          now,
        ],
      );
    });
    expectChanges((tx) => {
      tx.run('UPDATE connection_cards SET body=?, updated_at=? WHERE card_id=?', [
        JSON.stringify({ state: 'pending', label: 'v2' }),
        now + 1,
        'card_1',
      ]);
    });
    expectChanges((tx) => {
      tx.run('UPDATE connection_cards SET body=?, updated_at=? WHERE card_id=?', [
        JSON.stringify({ state: 'allowed', label: 'v2' }),
        now + 2,
        'card_1',
      ]);
    });

    // 9. connection_key_requests pending insert and leaving pending
    db.write((tx) => {
      tx.run(
        "INSERT OR IGNORE INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES('conv_t_0000','codex',NULL,'/tmp','full',?)",
        [now],
      );
      tx.run('DELETE FROM navigation_dirty');
    });
    expectChanges((tx) => {
      tx.run(
        'INSERT INTO connection_key_requests(request_id,conversation_id,requester_kind,requester_id,request_json,body,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
        [
          'kreq_1',
          'conv_t_0000',
          'ticket',
          't_0000',
          '{}',
          JSON.stringify({ state: 'pending', label: 'k1' }),
          now,
          now,
        ],
      );
    });
    expectChanges((tx) => {
      tx.run('UPDATE connection_key_requests SET body=?, updated_at=? WHERE request_id=?', [
        JSON.stringify({ state: 'fulfilled', label: 'k1' }),
        now + 1,
        'kreq_1',
      ]);
    });

    // 10. Dirty navigation returns unavailable
    db.write((tx) => {
      tx.run("INSERT INTO navigation_dirty(kind,id) VALUES('tickets','t_0000')");
    });
    expect(captureRev()).toBe('unavailable');
  });

  it('NotificationLoop.push_live_activities skips database.write on no-change wakes and writes when cards change', async () => {
    const db = fixture();
    const now = 1_750_000_000;
    seedReviewDb(db, 10, 2, now);

    db.write((tx) => {
      initialize_notifications(tx, now);
      const cards = read_review_cards(tx)!;
      const shown = cards.map(shown_card);
      for (const idx of [1, 2]) {
        const dev = {
          device_token: `tok_${idx}`,
          bundle_id: 'com.example.panels',
          environment: 'production' as const,
        };
        apns_data.register_device(tx, { ...dev, now });
        live_activity_data.register_live_activity(
          tx,
          dev,
          {
            push_to_start_token: `pts_${idx}`,
            update_token: `upd_${idx}`,
            registration_version: 1,
            revision: 1,
            observed_generation: 1,
            activities: [{ id: `act_${idx}`, generation: 1, state: 'active' }],
            selected_activity_id: `act_${idx}`,
          },
          now,
        );
        tx.run(
          'UPDATE notification_live_activities SET last_cards_json=?, started_at=? WHERE update_token=?',
          [JSON.stringify(shown), now, `upd_${idx}`],
        );
      }
    });

    let liveActivityWriteLocks = 0;
    let liveActivitySends = 0;
    const wrappedDb: Database = {
      ...db,
      write<T>(fn: (tx: TransactionSql) => T): T {
        return db.write((tx) => {
          const origGet = tx.get.bind(tx);
          const tracked: TransactionSql = {
            ...tx,
            get(query: string, params?: SqlParameters) {
              if (query.includes('notification_live_activities')) liveActivityWriteLocks++;
              return origGet(query, params);
            },
          } as TransactionSql;
          return fn(tracked);
        });
      },
    } as Database;

    const loop = new NotificationLoop({
      database: wrappedDb,
      clock: new TestClock(new Date((now + 10) * 1000).toISOString()),
      canonical_origin: 'https://example.test',
      adapter: { send: async () => ({ delivered: true, status: 200 }) },
      apns_adapter: {
        reaches: () => true,
        send: async () => ({ delivered: true, status: 200 }),
        send_live_activity: async () => {
          liveActivitySends++;
          return { delivered: true, status: 200 };
        },
        close: async () => {},
      },
    });

    // No-change wake: 0 live-activity write locks, 0 sends
    expect(await loop.poll_once()).toBe(0);
    expect(liveActivityWriteLocks).toBe(0);
    expect(liveActivitySends).toBe(0);

    // Mutate review cards (skip one ticket) -> now poll_once MUST open write lock and send to both devices
    db.write((tx) => {
      tx.run(
        'INSERT INTO review_skips(entry_kind,entry_id,marks_json,skipped_at_ms,whole) VALUES(?,?,?,?,?)',
        [
          'ticket',
          't_0001',
          JSON.stringify({
            proposal: {
              identity: JSON.stringify(['t_0001', 'plan', 'plan', now - 4999, 2]),
              order: [now - 4999, 2],
            },
            messages: {},
            asks: {},
          }),
          (now + 10) * 1000,
          1,
        ],
      );
    });

    expect(await loop.poll_once()).toBe(2);
    expect(liveActivityWriteLocks).toBe(2);
    expect(liveActivitySends).toBe(2);
  });
});
