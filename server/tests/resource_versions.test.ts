import type { FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { PlannerError } from '../core/contracts.ts';
import { revisionFor } from '../resource_versions/logic/index.ts';
import { capture, providers } from '../resource_versions/registry.ts';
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
    const read = (key: string) =>
      db.read((sql) => {
        const snapshot = capture(providers, sql, {} as FastifyRequest, key);
        return snapshot && { revision: snapshot.revision, body: snapshot.read() };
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
    expect(() => read('/api/tickets/absent/title')).toThrow(PlannerError);
    expect(read(`/api/managers/${manager_id}/workspace`)).toBeNull();
  });
});
