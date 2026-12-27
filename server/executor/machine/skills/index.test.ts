import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { MachineSkillsPublisher } from './index.ts';

const skill = (name: string) => ({
  skill_name: name,
  source_text: `---\nname: ${name}\ndescription: ${name} test skill\n---\n\nBody.\n`,
});
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// fx skips a linked skill, so its copies must be real files that follow the text and spare what a
// person made.
test('publication links or copies into the home skills folder the driver names', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mac-skills-'));
  roots.push(root);
  const home = join(root, 'provider'),
    skills = join(home, 'agent', 'skills');
  mkdirSync(join(skills, 'own-skill'), { recursive: true });
  const server = join(root, 'server-data');
  for (const name of ['panels', 'panels-worker']) {
    mkdirSync(join(server, 'skills', name), { recursive: true });
    writeFileSync(join(server, 'skills', name, 'SKILL.md'), 'old server copy');
    symlinkSync(join(server, 'skills', name), join(skills, name));
  }
  const publisher = new MachineSkillsPublisher((error) => {
    throw error;
  });
  const publish = (skill_form: 'links' | 'copies', text = '') =>
    publisher.install_native_skill_snapshot(
      {
        required_skill_names: ['panels', 'panels-worker'],
        sources: ['panels', 'panels-worker'].map((name) => {
          const source = skill(name);
          return { ...source, source_text: source.source_text + text };
        }),
      },
      {
        root: join(root, 'state'),
        native_home: home,
        native_skills_directory: 'agent/skills',
        skill_form,
        owner_kind: 'ticket',
        legacy_server_skill_parent: server,
      },
    );
  const link = join(skills, 'panels'),
    copy = join(link, 'SKILL.md');
  try {
    publisher.start();
    expect(readlinkSync(link)).toBe(join(server, 'skills', 'panels'));
    await publish('links');
    expect(readlinkSync(link)).toContain(join(root, 'state', 'skills'));
    expect(readdirSync(skills).sort()).toEqual(['own-skill', 'panels', 'panels-worker']);

    await publish('copies');
    expect(lstatSync(link).isDirectory()).toBe(true);
    expect(lstatSync(copy).isFile()).toBe(true);
    await publish('copies', 'Changed.\n');
    expect(readFileSync(copy, 'utf8')).toContain('Changed.');
    writeFileSync(copy, 'edited by hand');
    cpSync(link, join(skills, 'copy-of-a-person'), { recursive: true });
    await publish('copies', 'Changed.\n');
    expect(readFileSync(copy, 'utf8')).toContain('Changed.');
    expect(readdirSync(skills).sort()).toEqual([
      'copy-of-a-person',
      'own-skill',
      'panels',
      'panels-worker',
    ]);

    rmSync(link, { recursive: true });
    mkdirSync(link);
    writeFileSync(copy, 'the person made it');
    await expect(publish('copies')).rejects.toThrow('refuses entry: panels');
    expect(readFileSync(copy, 'utf8')).toBe('the person made it');
  } finally {
    await publisher.stop({ deadline: performance.now() / 1000 + 5 });
  }
});
