import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../../core/database/contracts.ts';
import { check_discovery } from '../../executor/machine/testing/skill_discovery.ts';
import { home_machine_id } from '../../machines/home.ts';
import { list_machines } from '../../machines/data.ts';
import { read_canonical_skill_snapshot } from '../../executor/data/skills.ts';
import { FilesService } from '../../executor/machine/files.ts';
import { decode_value, encode_value } from '../../executor/protocol.ts';
import { personal_skill_routes } from '../personal_routes.ts';
import { stored_zip } from '../../tests/stored_zip.ts';
import { write_skill_source } from '../data.ts';

// Neither the publisher nor the scanner alone can prove that a stale choice stays out of agent starts.
export function skill_settings_fixture(database: Database) {
  const machine_id = database.read(home_machine_id);
  const home = mkdtempSync(join(tmpdir(), 'copy-skills-'));
  const folder = join(home, '.agents', 'skills', 'report');
  mkdirSync(join(folder, 'scripts'), { recursive: true });
  const source = join(folder, 'SKILL.md');
  const text = '---\nname: report\ndescription: Write a report\n---\n\nRead the table.\n';
  writeFileSync(source, text);
  writeFileSync(join(folder, 'scripts', 'table.sh'), 'echo table', { mode: 0o700 });
  const files = new FilesService();
  const routes = personal_skill_routes({
    async ask_discovery(machine, request) {
      if (machine !== machine_id) return null;
      const command = decode_value(
        encode_value(
          {
            command_id: 'find',
            command_sequence: 1,
            created_at_vps_ms: 1,
            child_command: null,
            model_list_request: null,
            discovery_request: request,
          },
          'MailboxCommand',
        ),
        'MailboxCommand',
      );
      const result = await files.discover_skills(home, command.discovery_request!);
      return decode_value(
        encode_value(
          {
            command_id: 'find',
            model_list: null,
            child_outcome: null,
            discovery_result: result,
          },
          'CommandResult',
        ),
        'CommandResult',
      ).discovery_result!;
    },
  });
  return {
    routes,
    async check(app: FastifyInstance) {
      check_discovery(home);
      const snapshot = (destination: string | null = machine_id) =>
        database.read((sql) =>
          read_canonical_skill_snapshot(sql, { kind: 'chief', id: 'chief' }, destination),
        );
      const before = snapshot(null);
      expect(snapshot()).toEqual(before);
      const url = '/api/personal-skills';
      const list = await app.inject({ url });
      expect(list.statusCode, list.body).toBe(200);
      const { found, away } = list.json();
      expect(away).toHaveLength(database.read(list_machines).length - 1);
      expect(found).toHaveLength(1);
      expect(list.body).not.toContain('Read the table');
      const { id, revision } = found[0],
        payload = { id, revision, machine_id };
      const copy = () => app.inject({ method: 'POST', url: url + '/copy', payload });
      const preview = await app.inject({ method: 'POST', url: url + '/preview', payload });
      expect(preview.json()).toEqual({ text });
      writeFileSync(source, text + 'changed');
      expect((await copy()).statusCode).toBe(400);
      expect(snapshot()).toEqual(before);
      writeFileSync(source, text);
      const result = await copy();
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).toMatchObject({ name: 'report', text, files: ['scripts/table.sh'] });
      const listed = await app.inject({ url });
      expect(listed.json().mine[0]).not.toHaveProperty('text');
      const detail = await app.inject({ url: url + '/saved/report?revision=' + revision });
      expect(detail.json()).toMatchObject({ text, files: ['scripts/table.sh'] });
      expect(snapshot(null)).toEqual(before);
      const latest = snapshot();
      expect(snapshot('another-machine').sources.at(-1)?.shared_folder).toBeUndefined();
      expect(latest.required_skill_names).toEqual(before.required_skill_names);
      expect(latest.sources.at(-1)).toEqual({
        skill_name: 'report',
        source_text: text,
        personal: true,
        shared_folder: 'report',
        files: [
          {
            path: 'scripts/table.sh',
            content: Buffer.from('echo table').toString('base64'),
            executable: true,
          },
        ],
      });
      expect(() =>
        database.write((tx) => write_skill_source(tx, 'report', text, { now: 1 })),
      ).toThrow('personal skill');
      const edit = await app.inject({
        method: 'PATCH',
        url: url + '/report',
        payload: { revision, description: 'New report', body: 'Read all tables.' },
      });
      expect(edit.statusCode, edit.body).toBe(200);
      expect(snapshot().sources.at(-1)?.shared_folder).toBe('report');
      expect(snapshot().sources.at(-1)?.files).toEqual(latest.sources.at(-1)?.files);
      expect((await copy()).statusCode).toBe(409);
      const remove = (revision: string) =>
        app.inject({ method: 'DELETE', url: url + '/report', payload: { revision } });
      expect((await remove(revision)).statusCode).toBe(409);
      expect((await remove(edit.json().revision)).statusCode).toBe(200);
      expect(snapshot()).toEqual(before);

      const preview_archive = (entries: Record<string, string>) =>
        app.inject({
          method: 'POST',
          url: url + '/import',
          payload: {
            filename: 'report.skill',
            content: stored_zip({ 'report/SKILL.md': text, ...entries }).toString('base64'),
          },
        });
      const fake_key = 'ghp_' + 'a'.repeat(36);
      const refused = await preview_archive({ 'report/example.txt': fake_key });
      expect(refused.statusCode).toBe(400);
      expect(refused.body).not.toContain(fake_key);
      expect((await preview_archive({ '../escape': 'outside' })).statusCode).toBe(400);
      const archive = await preview_archive({
        'report/.env': fake_key,
        'report/synced/example.txt': fake_key,
        'report/design-tokens/tokens.json': '{}',
        'mcp-builder/SKILL.md': text.replace('name: report', 'name: mcp-builder'),
        'mcp-builder/config.json': '{}',
        'vercel-cli-with-tokens/SKILL.md': text.replace(
          'name: report',
          'name: vercel-cli-with-tokens',
        ),
        'vercel-cli-with-tokens/auth-setup/config.json': fake_key,
        'report/scripts/table.sh': 'echo table',
      });
      expect(archive.statusCode, archive.body).toBe(200);
      const {
        id: review,
        choices: [choice, builder, refusedSkill],
      } = archive.json();
      expect(builder).toMatchObject({
        name: 'mcp-builder',
        attachments: [{ path: 'config.json' }],
      });
      expect(refusedSkill).toEqual({
        label: 'vercel-cli-with-tokens',
        error: expect.stringMatching(/key/),
      });
      expect(archive.body).not.toContain(fake_key);
      expect(choice.skipped).toEqual(['.env (hidden)', 'synced/example.txt (synced folder)']);
      expect(choice.attachments).toEqual([
        { path: 'design-tokens/tokens.json', executable: false },
        { path: 'scripts/table.sh', executable: false },
      ]);
      const expected = [
        {
          path: 'design-tokens/tokens.json',
          content: Buffer.from('{}').toString('base64'),
          executable: false,
        },
        {
          path: 'scripts/table.sh',
          content: Buffer.from('echo table').toString('base64'),
          executable: false,
        },
      ];
      expect(snapshot()).toEqual(before);
      const add = (skill: object) =>
        app.inject({
          method: 'POST',
          url: url + '/add',
          payload: { source: 'file', review, skills: [{ index: 0, ...skill }] },
        });
      expect((await add({ revision: 'unseen' })).statusCode).toBe(409);
      expect((await add({ revision: choice.revision })).statusCode).toBe(200);
      expect(snapshot('another-machine').sources.at(-1)).toMatchObject({
        source_text: text,
        files: expected,
      });
      expect((await remove(choice.revision)).statusCode).toBe(200);
    },
    async close() {
      await files.stop({ deadline: performance.now() / 1000 + 5 });
      rmSync(home, { recursive: true, force: true });
    },
  };
}
