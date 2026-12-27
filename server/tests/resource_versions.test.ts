import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { PlannerError } from '../core/contracts.ts';
import { revisionFor } from '../resource_versions/logic/index.ts';
import { capture, providers } from '../resource_versions/registry.ts';
import { link_ticket_conversation } from '../tickets/testing/conversation_link.ts';
import { create, fixture, manager } from './ticket_fixture.ts';

describe('resource revision probe', () => {
  it('answers each key by itself, and versions a title but not the full Manager read', () => {
    const answer = (key: string) => {
      if (key === '/api/tickets/deleted/workspace')
        throw new PlannerError('not_found', 'ticket not found');
      return key === '/api/projects' ? { revision: '7' } : null;
    };
    const keys = [
      '/api/projects',
      '/api/tickets/deleted/workspace',
      '/api/unregistered',
      'not-a-key',
    ];
    expect(keys.map((key) => revisionFor(key, answer))).toEqual(['7', null, null, null]);
    expect(() =>
      revisionFor('/api/projects', () => {
        throw new TypeError('provider defect');
      }),
    ).toThrow('provider defect');

    // Risk: a chat keeps an old name after a rename, or the full Manager read gains a version. That
    // read lists files from the disk, so a version cannot see a new file (#1815).
    const db = fixture();
    const ticket_id = create(db).id;
    const manager_id = manager(db, 'Orchard');
    const read = (key: string, held?: string) =>
      db.read((sql) => {
        const snapshot = capture(
          providers,
          sql,
          { raw: { rawHeaders: [] }, headers: {} } as unknown as FastifyRequest,
          key,
        );
        return snapshot && { revision: snapshot.revision, body: snapshot.read(held) };
      });
    for (const [table, id, key] of [
      ['tickets', ticket_id, `/api/tickets/${ticket_id}/title`],
      ['managers', manager_id, `/api/managers/${manager_id}/title`],
    ]) {
      const before = read(key)!;
      db.write((tx) => tx.run(`UPDATE ${table} SET recap='New recap' WHERE id=?`, [id]));
      expect(read(key)).toEqual(before);
      db.write((tx) => tx.run(`UPDATE ${table} SET title='Renamed' WHERE id=?`, [id]));
      const after = read(key)!;
      expect(after.body).toEqual({ title: 'Renamed' });
      expect(after.revision).not.toBe(before.revision);
    }
    // Risk (#121): a state change of a large Ticket sends its text again. Risk (#1452): the page and
    // the sidebar show different states of one Ticket.
    const page = `/api/tickets/${ticket_id}/workspace`;
    const full = read(page)!;
    const text_sha256 = (full.body as { text_sha256: string }).text_sha256;
    expect(full.body).toMatchObject({ group: 'agent', agent_state: 'idle', worker_setup: null });
    db.write((tx) =>
      tx.run(
        'INSERT INTO ticket_worker_setups(ticket_id,conversation_id,machine_id,step,began_at) SELECT id,?,machine_id,?,1 FROM tickets WHERE id=?',
        ['setup', 'starting_worker', ticket_id],
      ),
    );
    const started = read(page, text_sha256)!;
    expect(started.revision).not.toBe(full.revision);
    expect(started.body).toMatchObject({ agent_state: 'setting_up', text_unchanged: true });
    expect(started.body).not.toHaveProperty('field_values');
    expect(read(page, 'old')!.body).toHaveProperty('field_values');
    // A move to another Reviewer renews the number of the proposal, and not its text.
    db.write((tx) =>
      tx.run('UPDATE tickets SET proposal_id=1,pending_proposal=? WHERE id=?', [
        JSON.stringify({
          field: 'what_changes',
          body: 'Long',
          proposed_by: 'agent',
          created_at: 1,
        }),
        ticket_id,
      ]),
    );
    const { text_sha256: proposed } = read(page)!.body as { text_sha256: string };
    db.write((tx) => tx.run('UPDATE tickets SET proposal_id=2 WHERE id=?', [ticket_id]));
    expect((read(page, proposed)!.body as { pending_proposal: object }).pending_proposal).toEqual({
      field: 'what_changes',
      proposed_by: 'agent',
      created_at: 1,
      proposal_id: 2,
    });
    // Risk: each message of a running Worker makes every open Ticket read again.
    db.write((tx) => {
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES('worker','codex',NULL,'/tmp','full',1)",
      );
      link_ticket_conversation(tx, ticket_id, 'worker', 1);
    });
    const publish = (activity: string, working: boolean) =>
      db.write((tx) => {
        tx.run('DELETE FROM signal_publication_values');
        tx.run(
          'INSERT INTO signal_publication_values(conversation_id,revision,value) VALUES(?,1,?)',
          [
            'worker',
            JSON.stringify({
              attention: {
                activity,
                signal: { working, message_for_owner: false },
                awaiting_answer: false,
                open_questions: [],
                last_turn_failed: false,
                unread_urgent_message: null,
              },
            }),
          ],
        );
      });
    publish('starting', true);
    const running = read(page)!;
    expect(running.body).toMatchObject({ agent_state: 'working' });
    publish('working', true);
    expect(read(page)!.revision).toBe(running.revision);
    publish('idle', false);
    expect(read(page)!.revision).not.toBe(running.revision);
    expect(() => read('/api/tickets/absent/title')).toThrow(PlannerError);
    expect(read(`/api/managers/${manager_id}/workspace`)).toBeNull();
  });
});
