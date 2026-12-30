import { createHash } from 'node:crypto';
import { ExecutorHttpError } from '../transport/errors.ts';
import { SkillTransfer } from './transfer.ts';
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { prepare_native_skill_publication } from '../../../skills/native_publication.ts';
import { validate_skill_files, validate_skill_snapshot } from '../../skills.ts';
import { check_start_with_personal_folder } from '../testing/skill_start.ts';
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'mac-skills-')));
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
    reject_unsafe_files();
    preserve_new_folder(root);
    const original = await publish('links');
    // A start with the live text-only snapshot keeps its existing directory and links.
    expect(original).toBe(
      join(
        root,
        'state',
        'skills',
        'e0120667aeb82616ea6acf86845e957a903490c0437ec3613acb0dfc9b43f29c',
      ),
    );
    expect(readlinkSync(link)).toBe(join(original, 'skills', 'panels'));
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

    for (const form of ['links', 'copies'] as const) {
      await check_script_updates(publisher, root, form);
      await check_start_with_personal_folder(form);
    }
    rmSync(link, { recursive: true });
    writeFileSync(link, 'a file blocking a skill');
    await expect(publish('copies')).rejects.toThrow('refuses entry: panels');
    expect(readFileSync(link, 'utf8')).toBe('a file blocking a skill');
  } finally {
    await publisher.stop({ deadline: performance.now() / 1000 + 5 });
  }
});

function preserve_new_folder(root: string) {
  const entries = new Map<string, string | null>();
  const publication = prepare_native_skill_publication(
    root,
    join(root, 'state/skills/set/skills'),
    {
      policy: {
        kind: 'mac-owned',
        state_root: join(root, 'state'),
        skills_directory: 'skills',
        source_names: ['panels'],
        directory: {
          assert_current() {},
          is_current: () => false,
          is_directory: () => true,
          list: () => [...entries].map(([name, target]) => ({ name, target })),
          read: (name) => entries.get(name),
          remove: (name) => entries.delete(name),
          create(name, target) {
            entries.set(name, target);
            entries.set('panels', null);
          },
          replace() {
            throw new Error('Replaced a folder that belongs to a person');
          },
        },
      },
    },
  );
  expect(() => publication.publish()).toThrow('refuses entry: panels');
  expect([...entries]).toEqual([['panels', null]]);
}

function reject_unsafe_files() {
  const file = (path: string) => ({ path, content: '', executable: false });
  for (const paths of [
    ['/outside'],
    ['a/../outside'],
    ['a//b'],
    ['a\\b'],
    ['.env'],
    ['nested/.secret'],
    ['SKILL.md'],
    ['skill.md/another'],
    ['a', 'a/b'],
    ['a/b', 'a'],
    ['a', 'A'],
    ['a/b', 'a/b'],
  ])
    expect(() => validate_skill_files(paths.map(file))).toThrow();
  expect(() => validate_skill_files([{ ...file('a'), content: '?' }])).toThrow('encoding');
  const required_skill_names = ['panels', 'panels-worker'];
  expect(() =>
    validate_skill_snapshot({ required_skill_names, sources: [skill('panels')] }, 'ticket'),
  ).toThrow('required canonical skill is absent');
  expect(() =>
    validate_skill_snapshot(
      {
        required_skill_names,
        sources: [skill('panels'), { ...skill('panels-worker'), personal: true }],
      },
      'ticket',
    ),
  ).toThrow('reserved skill name');
}

async function check_script_updates(
  publisher: MachineSkillsPublisher,
  root: string,
  skill_form: 'copies' | 'links',
) {
  const binary = Buffer.from([0, 255, 1]);
  const publish = (text: string, executable = true) =>
    publisher.install_native_skill_snapshot(
      {
        required_skill_names: ['panels'],
        sources: [
          skill('panels'),
          {
            ...skill('garden'),
            personal: true,
            files: [
              {
                path: 'tools/bin/run',
                content: Buffer.from(text).toString('base64'),
                executable,
              },
              { path: 'tools/data', content: binary.toString('base64'), executable: false },
            ],
          },
        ],
      },
      {
        root: join(root, 'state'),
        native_home: root,
        native_skills_directory: 'skills',
        skill_form,
        owner_kind: 'conversation',
      },
    );
  const garden = join(root, 'skills', 'garden');
  const run = join(garden, 'tools/bin/run');
  const first = await publish('echo first');
  expect(lstatSync(garden).isSymbolicLink()).toBe(skill_form === 'links');
  expect(readFileSync(join(garden, 'tools/data'))).toEqual(binary);
  expect(statSync(run).mode & 0o100).toBeTruthy();
  expect(readFileSync(run, 'utf8')).toBe('echo first');
  const second = await publish('echo second');
  expect(second).not.toBe(first);
  expect(readFileSync(run, 'utf8')).toBe('echo second');
  chmodSync(run, 0o600);
  expect(await publish('echo second')).toBe(second);
  expect(statSync(run).mode & 0o100).toBeTruthy();
  expect(await publish('echo second', false)).not.toBe(second);
  expect(statSync(run).mode & 0o111).toBe(0);
  rmSync(join(garden, 'tools/bin'), { recursive: true });
  symlinkSync(root, join(garden, 'tools/bin'));
  writeFileSync(join(root, 'run'), 'private');
  await publish('echo second', false);
  expect(readFileSync(run, 'utf8')).toBe('echo second');
  expect(readFileSync(join(root, 'run'), 'utf8')).toBe('private');
  // The old published folder can have different casing from the new standard name.
  writeFileSync(join(root, 'skills', 'notes'), 'personal file');
  await publisher.install_native_skill_snapshot(
    {
      required_skill_names: ['panels'],
      sources: [skill('panels'), skill('Garden'), { ...skill('notes'), personal: true }],
    },
    {
      root: join(root, 'state'),
      native_home: root,
      native_skills_directory: 'skills',
      skill_form,
      owner_kind: 'conversation',
    },
  );
  expect(readFileSync(join(root, 'skills/Garden/SKILL.md'), 'utf8')).toBe(
    skill('Garden').source_text,
  );
  expect(readFileSync(join(root, 'skills/notes'), 'utf8')).toBe('personal file');
  rmSync(join(root, 'skills/notes'));
}

test('one unavailable account does not prevent an update to the next account', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skill-accounts-')));
  roots.push(root);
  const state = join(root, 'state'),
    home = join(root, 'available'),
    blocked = join(root, 'unavailable');
  mkdirSync(home);
  writeFileSync(blocked, 'This account is unavailable.');
  const publisher = new MachineSkillsPublisher((error) => {
    throw error;
  });
  const copy = (text: string) => ({
    name: 'garden',
    digest: createHash('sha256').update(text).digest('hex'),
    source: { ...skill('garden'), personal: true, source_text: skill('garden').source_text + text },
  });
  try {
    await publisher.update_personal(state, [], [copy('First')]);
    await publisher.install_native_skill_snapshot(
      { personal_version: 'first', required_skill_names: ['panels'], sources: [skill('panels')] },
      {
        root: state,
        native_home: home,
        native_skills_directory: 'skills',
        skill_form: 'copies',
        owner_kind: 'conversation',
      },
    );
    const file = join(home, 'skills/garden/SKILL.md');
    expect(readFileSync(file, 'utf8')).toContain('First');
    await publisher.update_personal(
      state,
      [blocked, home].map((path) => ({ path, skills_directory: 'skills', skill_form: 'copies' })),
      [copy('Second')],
    );
    expect(readFileSync(file, 'utf8')).toContain('Second');
  } finally {
    await publisher.stop({ deadline: performance.now() / 1000 + 5 });
  }
});

test('a responsive home can fail one file repeatedly without holding the other skills back', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skill-replies-')));
  roots.push(root);
  const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const files = new Map<string, Buffer>();
  const entries = ['missing', 'unavailable', 'damaged', 'recovered', 'garden'].map((name) => {
    const bytes = Buffer.from(JSON.stringify({ ...skill(name), personal: true, files: [] }));
    const digest = hash(bytes);
    files.set(digest, bytes);
    return { name, digest };
  });
  const index = Buffer.from(JSON.stringify(entries)),
    version = hash(index);
  let interrupted = true;
  const installed: string[] = [];
  const transfer = new SkillTransfer(
    root,
    async (key) => {
      if (key === 'current') return Buffer.from(version);
      if (key === version) return index;
      const file = files.get(key)!;
      switch (JSON.parse(file.toString()).skill_name) {
        case 'missing':
          throw new ExecutorHttpError(404, 'not_found');
        case 'unavailable':
          throw new ExecutorHttpError(500, 'error');
        case 'damaged':
          return Buffer.from('different bytes');
        case 'recovered':
          if (interrupted) {
            interrupted = false;
            throw new ExecutorHttpError(500, 'error');
          }
      }
      return file;
    },
    async (copies) => {
      installed.push(...copies.map((copy) => copy.name));
    },
  );
  await transfer.for_start(AbortSignal.timeout(6000), () => {});
  expect(installed).toEqual(['recovered', 'garden']);
  expect(transfer.issues).toEqual([
    expect.stringMatching(/missing.*404/),
    expect.stringMatching(/unavailable.*500/),
    expect.stringMatching(/damaged.*did not match/),
  ]);
});
