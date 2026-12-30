import { truncateSync, linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { COPY_MARKER } from '../../../skills/native_publication.ts';
import { discover_skills } from '../skills/discovery.ts';

const source = (name: string) =>
  `---\r\nname: ${name}\r\ndescription: Read the sample.\r\n---\r\n\r\nKeep this exact body.\r\n`;
function skill(directory: string, name: string) {
  const path = join(directory, name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'SKILL.md'), source(name));
  return path;
}
const key = 'ghp_' + 'a'.repeat(36);

export function check_discovery(root: string) {
  const home = join(root, 'scan');
  const list = () => discover_skills(home, { operation: 'list' }).skills!;
  for (const name of ['.claude', '.codex', '.agents'])
    mkdirSync(join(home, name, 'skills'), { recursive: true });
  {
    const shared = join(home, '.agents/skills');
    const program = join(home, '.claude/skills');
    const other = join(home, '.codex/skills');
    const library = skill(join(home, 'Library'), 'draft');
    symlinkSync(library, join(program, 'alias'));
    symlinkSync(library, join(shared, 'draft'));
    const visible = skill(shared, 'check');
    symlinkSync(visible, join(other, 'shared-link'));
    skill(program, 'panels-worker');
    skill(program, '.internal');
    skill(join(home, 'project', 'skills'), 'local');
    symlinkSync(skill(join(program, 'synced'), 'remote'), join(shared, 'remote'));
    symlinkSync(skill(join(home, '.hidden'), 'private'), join(shared, 'hidden'));
    symlinkSync(skill(join(root, 'home-extra'), 'outside'), join(program, 'outside'));
    symlinkSync('loop', join(program, 'loop'));
    symlinkSync(
      skill(join(home, 'skills', 'f'.repeat(64), 'skills'), 'installed'),
      join(shared, 'installed'),
    );
    writeFileSync(join(skill(program, 'copy'), COPY_MARKER), 'invented');
    const fake = join(program, 'fake');
    mkdirSync(fake);
    symlinkSync(join(library, 'SKILL.md'), join(fake, 'SKILL.md'));
    expect(list().map((x) => [x.name, x.agents])).toEqual([
      ['draft', ['Claude Code', 'Shared']],
      ['check', ['Codex', 'Shared']],
    ]);
    rmSync(other, { recursive: true });
    symlinkSync(join(home, 'project', 'skills'), other);
    expect(list().map((x) => x.name)).toEqual(['draft', 'check']);

    rmSync(other);
    mkdirSync(other);
  }
  {
    const dir = skill(join(home, '.codex/skills'), 'compose');
    const scripts = join(dir, 'scripts');
    mkdirSync(scripts);
    mkdirSync(join(dir, '.private'));
    mkdirSync(join(dir, 'synced'));
    for (const file of ['.private/test', '.env', 'scripts/.env', 'synced/example'])
      writeFileSync(join(dir, file), key);
    const visible = [
      'auth.json',
      'config.json',
      'config.toml',
      'credentials.json',
      'mcp.json',
      'mcp_servers.json',
      'sample_mcp_settings.json',
      'settings.local.json',
      'tokens.json',
    ];
    for (const file of visible) writeFileSync(join(dir, file), '{}');
    symlinkSync(dir, join(scripts, 'loop'));
    symlinkSync(join(dir, '.env'), join(dir, 'linked'));
    const script = '#!/bin/sh\necho example\n';
    writeFileSync(join(scripts, 'config.sh'), script, { mode: 0o700 });
    const binary = Buffer.from([0, 255, 1, 128]);
    writeFileSync(join(dir, 'sample.bin'), binary);
    const row = list().find((item) => item.name === 'compose')!;
    expect(row).toEqual({
      id: expect.any(String),
      revision: expect.any(String),
      name: 'compose',
      description: 'Read the sample.',
      agents: ['Codex'],
      files: [...visible, 'sample.bin', 'scripts/config.sh'].sort(),
    });
    const { id, revision } = row;
    const text = source('compose');
    expect(discover_skills(home, { operation: 'preview', id, revision })).toEqual({ text });
    expect(discover_skills(home, { operation: 'copy', id, revision })).toEqual({
      text,
      files: [
        ...visible.map((path) => ({
          path,
          content: Buffer.from('{}').toString('base64'),
          executable: false,
        })),
        { path: 'sample.bin', content: binary.toString('base64'), executable: false },
        {
          path: 'scripts/config.sh',
          content: Buffer.from(script).toString('base64'),
          executable: true,
        },
      ].sort((a, b) => (a.path < b.path ? -1 : 1)),
    });
    writeFileSync(join(dir, 'tokens.json'), key);
    expect(discover_skills(home, { operation: 'copy', id, revision })).toEqual({
      error: expect.stringMatching(/key/),
    });
    writeFileSync(join(dir, 'SKILL.md'), text + 'changed');
    expect(discover_skills(home, { operation: 'copy', id, revision })).toEqual({
      error: expect.stringMatching(/changed/),
    });
    const next = list()[0];
    writeFileSync(join(dir, 'new-file'), 'new');
    expect(discover_skills(home, { operation: 'copy', id, revision: next.revision })).toEqual({
      error: expect.stringMatching(/changed/),
    });
  }
  {
    const dir = join(home, '.agents/skills');
    writeFileSync(join(skill(dir, 'secret'), 'SKILL.md'), source('secret') + key);
    writeFileSync(join(skill(dir, 'example'), key), 'fake');
    writeFileSync(join(skill(dir, 'references'), 'notes.md'), key);
    writeFileSync(join(skill(dir, 'bad'), 'SKILL.md'), 'Missing metadata');
    const rows = list();
    expect(JSON.stringify(rows)).not.toContain(key);
    expect(rows.filter((row) => row.error?.includes('key')).map((row) => row.name)).toEqual([
      'example',
      'secret',
    ]);
    expect(rows.find((row) => row.name === 'bad')?.error).toBeTruthy();
    const { id, revision, error } = rows.find((row) => row.name === 'references')!;
    expect(error).toBeUndefined();
    expect(discover_skills(home, { operation: 'preview', id, revision })).toEqual({
      text: source('references'),
    });
    expect(discover_skills(home, { operation: 'copy', id, revision })).toEqual({
      error: expect.stringMatching(/key/),
    });
  }
  {
    const dir = skill(join(home, '.claude/skills'), 'draft');
    writeFileSync(join(root, 'external'), 'sample');
    linkSync(join(root, 'external'), join(dir, 'file'));
    const { id, revision } = list().find((row) => row.name === 'draft' && row.agents.length === 1)!;
    expect(discover_skills(home, { operation: 'copy', id, revision })).toEqual({
      error: expect.any(String),
    });
    rmSync(join(dir, 'file'));
    const bytes = Buffer.alloc(1024 * 1024, 17);
    writeFileSync(join(dir, 'file'), bytes);
    for (let i = 0; i < 1024; i++) writeFileSync(join(dir, 'item-' + i), '');
    const next = list().find((row) => row.id === id)!;
    const result = discover_skills(home, { operation: 'copy', id, revision: next.revision });
    expect(result.files).toHaveLength(1025);
    expect(Buffer.from(result.files![0].content, 'base64').equals(bytes)).toBe(true);
    truncateSync(join(dir, 'file'), 384 * 1024 * 1024);
    expect(
      discover_skills(home, { operation: 'copy', id, revision: next.revision }).error,
    ).toContain('384 MiB');
  }
}
