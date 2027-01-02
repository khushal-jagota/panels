import { expect, test, vi } from 'vitest';
import { fixture, create, propose, read, now, manager } from '../tests/ticket_fixture.ts';
import { delete_manager_rows } from '../managers/data.ts';
import { queue_deliveries, register_subscription, pending_deliveries } from './data.ts';
import { reconcile_attention } from './data.ts';
import * as preview from './logic/preview.ts';
import { notification_payload } from './payload.ts';
import { notification_payload as web_payload } from './web_push.ts';

// Optional copy failure must preserve a real canonical proposal and imported edge.
test('failed context enrichment commits its source and retains generic copy without private logs', () => {
  const db = fixture(),
    original = create(db);
  db.write((sql) =>
    register_subscription(sql, {
      endpoint: 'https://push.invalid/copy',
      p256dh: 'synthetic',
      auth: 'synthetic',
      now,
    }),
  );
  const diagnostic = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const enrich = vi.spyOn(preview, 'notification_label').mockImplementation(() => {
    throw new Error('private message words');
  });
  try {
    propose(db, original, 'Committed proposal');
    expect(read(db, original.id).pending_proposal?.body).toBe('Committed proposal');
    db.write((sql) => {
      expect(
        sql.get(
          'SELECT context_json FROM notification_attention_edges WHERE subject_id=? ORDER BY generation DESC LIMIT 1',
          [original.id],
        ),
      ).toEqual({ context_json: null });
      sql.run('DELETE FROM notification_attention_edges WHERE subject_id=?', [original.id]);
      sql.run('DELETE FROM notification_attention_state WHERE subject_id=?', [original.id]);
      reconcile_attention(sql);
    });
    expect(diagnostic).toHaveBeenCalled();
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private message words');
  } finally {
    enrich.mockRestore();
    diagnostic.mockRestore();
  }
  db.write((sql) => queue_deliveries(sql, now));
  const delivery = db
    .write((sql) => pending_deliveries(sql, now))
    .find((item) => item.edge.notification_type === 'awaiting_approval')!;
  expect(delivery.intent).toMatchObject({
    title: 'Regular Staff',
    body: 'Test ticket is ready for your review.',
    reply: null,
  });
});

test('APNs payload retains its original reply category and omits both fields without a reply', () => {
  const reply = {
    conversation_id: 'original',
    message_id: 'original:7',
    recipient_kind: 'ticket',
    recipient_id: 't_original',
  };
  const intent = {
    title: preview.notification_label(`[Wren](/files/${'x'.repeat(200)})`),
    body: 'Ready',
    route: '/#/workspace/t_original',
    tag: 'panels-ticket-t_original',
    reply,
  };
  const payload = JSON.parse(
    notification_payload(intent, 'https://panels.invalid', null).toString(),
  );
  expect(payload).toEqual({
    aps: {
      alert: { title: 'Wren', body: 'Ready' },
      sound: 'default',
      'thread-id': intent.tag,
      category: 'PANELS_MESSAGE_REPLY',
    },
    server_url: 'https://panels.invalid',
    route: intent.route,
    reply,
  });
  // An app with the new address offers its Reply button only under the new name.
  const renamed = JSON.parse(
    notification_payload(intent, 'https://panels.invalid', 'regularstaff').toString(),
  );
  expect(renamed.aps).toEqual({ ...payload.aps, category: 'REGULAR_STAFF_MESSAGE_REPLY' });
  const generic = JSON.parse(
    notification_payload({ ...intent, reply: null }, 'https://panels.invalid', null).toString(),
  );
  expect(generic.aps).not.toHaveProperty('category');
  expect(generic).not.toHaveProperty('reply');
  const urgent = JSON.parse(
    notification_payload({ ...intent, urgent: true }, 'https://panels.invalid', null).toString(),
  );
  expect(urgent.aps).toEqual({ ...payload.aps, 'interruption-level': 'time-sensitive' });
  expect(JSON.parse(web_payload({ ...intent, urgent: true })).urgent).toBe(true);
  expect(JSON.parse(web_payload(intent))).not.toHaveProperty('urgent');
  const manager = JSON.parse(
    notification_payload(
      { ...intent, route: '/#/workspace/manager/m_one' },
      'https://panels.invalid',
      null,
    ).toString(),
  );
  expect(manager.route).toBe('/#/workspace/item/m_one');
});

// The notification pass no longer scans for orphans, so a deleted Manager must take its rows.
test('deleting a Manager deletes its notification rows', () => {
  const db = fixture();
  const id = manager(db, 'Doomed manager');
  db.write((sql) => {
    sql.run(
      "INSERT INTO notification_attention_edges(subject_kind,subject_id,notification_type,generation,occurred_at) VALUES (?,?,'awaiting_reply',1,?)",
      ['manager', id, now],
    );
    sql.run(
      "INSERT INTO notification_attention_state(subject_kind,subject_id,notification_type,active,generation) VALUES (?,?,'awaiting_reply',1,1)",
      ['manager', id],
    );
    delete_manager_rows(sql, id, now);
  });
  for (const table of ['notification_attention_edges', 'notification_attention_state'])
    expect(db.read((sql) => sql.all(`SELECT 1 FROM ${table} WHERE subject_id=?`, [id]))).toEqual(
      [],
    );
});

test('reconcile_attention skips unchanged state rows on steady-state runs and still reconciles drift', () => {
  const db = fixture();
  const ticket = create(db);
  propose(db, ticket, 'Ready for review');
  db.write((sql) => reconcile_attention(sql));
  const snapshot = () =>
    db.read((sql) => ({
      state: sql.all(
        'SELECT subject_kind,subject_id,notification_type,active,generation FROM notification_attention_state ORDER BY subject_kind,subject_id,notification_type',
      ),
      edges: sql.all(
        'SELECT subject_kind,subject_id,notification_type,generation,decided FROM notification_attention_edges ORDER BY subject_kind,subject_id,notification_type,generation',
      ),
    }));
  const before = snapshot();
  let state_point_lookups = 0;
  db.write((sql) => {
    const wrapped: typeof sql = {
      ...sql,
      get(query, params) {
        if (query.includes('FROM notification_attention_state')) state_point_lookups++;
        return sql.get(query, params);
      },
    };
    reconcile_attention(wrapped);
  });
  expect(state_point_lookups).toBe(0);
  expect(snapshot()).toEqual(before);

  // Flip a stored state row out of sync and verify reconcile_attention repairs it.
  db.write((sql) => {
    sql.run(
      "UPDATE notification_attention_state SET active=0 WHERE subject_kind='ticket' AND subject_id=? AND notification_type='awaiting_approval'",
      [ticket.id],
    );
    reconcile_attention(sql);
  });
  const after = db.read((sql) =>
    sql.get<{ active: number; generation: number }>(
      "SELECT active,generation FROM notification_attention_state WHERE subject_kind='ticket' AND subject_id=? AND notification_type='awaiting_approval'",
      [ticket.id],
    ),
  );
  expect(after?.active).toBe(1);
});
