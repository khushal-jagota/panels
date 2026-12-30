import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { agent_home_text, prepare_agent_home, write_manager_frame } from './agent_home.ts';
import { starter_rules } from './starter_files.ts';

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'panels-agent-home-'));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

test('a new home gets the initial files and folders for its role, and what a Manager is for stands once at the top', async () => {
  await prepare_agent_home(home, 'manager');
  expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe(agent_home_text('manager'));
  expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe(agent_home_text('manager'));
  expect(readdirSync(join(home, 'rules'))).toEqual(['start-rules.md']);
  expect(readdirSync(home)).toContain('logs');
  // Risk: a rule that the agent took out comes back at the next start.
  rmSync(join(home, 'rules', 'start-rules.md'));
  const edited = Buffer.from(
    'Regular Staff\r\n/work/Panels/staff\r\nRun `panels manager list`.\r\n',
  );
  writeFileSync(join(home, 'CLAUDE.md'), edited);
  await prepare_agent_home(home, 'manager');
  expect(readFileSync(join(home, 'CLAUDE.md'))).toEqual(edited);
  expect(readdirSync(join(home, 'rules'))).toEqual([]);
  const worker = mkdtempSync(join(tmpdir(), 'panels-agent-home-'));
  try {
    await prepare_agent_home(worker, 'worker');
    expect(readdirSync(worker).sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'logs']);
    expect(readFileSync(join(worker, 'CLAUDE.md'), 'utf8')).toBe(agent_home_text('worker'));
  } finally {
    rmSync(worker, { recursive: true, force: true });
  }

  // Risk: the one write into a file that its Manager edited loses text, or a second try after a
  // failed start doubles it.
  const frame = `Grow ferns.\n\n${'A long old line. '.repeat(400)}`;
  const mine = '\nNotes first.\n\n## Map\n\nGrow ferns.\n\n# Not the title\n';
  writeFileSync(join(home, 'CLAUDE.md'), `# My router\n${mine}`);
  writeFileSync(join(home, 'AGENTS.md'), 'No title here.\n');
  await write_manager_frame(home, frame);
  await write_manager_frame(home, frame);
  const claude = readFileSync(join(home, 'CLAUDE.md'), 'utf8');
  expect(claude).toMatch(/^# My router\n\n## What this Manager is for\n\nThis is yours/);
  expect(claude.split(frame.trim())).toHaveLength(2);
  expect(claude.endsWith(`${frame.trim()}\n${mine}`)).toBe(true);
  const agents = readFileSync(join(home, 'AGENTS.md'), 'utf8');
  expect(agents).toMatch(/^## What this Manager is for\n/);
  expect(agents.endsWith(`${frame.trim()}\n\nNo title here.\n`)).toBe(true);
  expect(readdirSync(home).sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'logs', 'rules']);
  // The two names can be one file.
  rmSync(join(home, 'AGENTS.md'));
  symlinkSync('CLAUDE.md', join(home, 'AGENTS.md'));
  await write_manager_frame(home, 'Grow moss.');
  expect(readFileSync(join(home, 'AGENTS.md'), 'utf8').split('Grow moss.')).toHaveLength(2);
});

// Risk: Workers lost builds in TMPDIR, and ran Git in the Ticket folder.
test('a Worker home names build-cache, the worktree, and the Mac shell only on a Mac', () => {
  for (const role of ['worker', 'manager', 'chief'] as const) {
    expect(agent_home_text(role)).toContain('`panels --help`');
    expect(agent_home_text(role, false, true)).toContain('`staff --help`');
    expect(agent_home_text(role, false, true)).not.toContain('`panels ');
  }
  const linux = agent_home_text('worker', false);
  const mac = agent_home_text('worker', true);
  for (const text of [linux, mac]) {
    expect(text).toContain('not a Git checkout');
    expect(text).toContain('`build-cache/`');
  }
  expect(linux).not.toContain('zsh');
  expect(mac).toContain('zsh');
});

// Risk: a rewrite of the home at every start would erase the agent's own router and its other
// files.
test.each(['manager', 'worker'] as const)(
  'a %s home keeps its own CLAUDE.md, AGENTS.md and other files at the next start',
  async (role) => {
    writeFileSync(join(home, 'CLAUDE.md'), 'my own router');
    writeFileSync(join(home, 'AGENTS.md'), 'my own router, for Codex');
    writeFileSync(join(home, 'notes.md'), 'notes');
    mkdirSync(join(home, 'rules'));
    writeFileSync(join(home, 'rules', 'distribution.md'), 'a rule');
    mkdirSync(join(home, 'logs'));
    writeFileSync(join(home, 'logs', 'tools.md'), '- a problem');

    await prepare_agent_home(home, role);
    await prepare_agent_home(home, role);

    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('my own router');
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe('my own router, for Codex');
    expect(readFileSync(join(home, 'notes.md'), 'utf8')).toBe('notes');
    expect(readFileSync(join(home, 'rules', 'distribution.md'), 'utf8')).toBe('a rule');
    expect(readdirSync(join(home, 'rules'))).toEqual(['distribution.md']);
    expect(readFileSync(join(home, 'logs', 'tools.md'), 'utf8')).toBe('- a problem');
  },
);

// Risk: an old home goes on asking for lists of problems, or loses what the agent wrote around
// that request.
test('an old home stops asking for lists of problems', async () => {
  for (const role of ['chief', 'manager', 'worker'] as const) {
    const folder = join(home, role);
    const start = (enabled?: boolean) => prepare_agent_home(folder, role, false, true, enabled);
    await start(false);
    const log = join(folder, 'logs', 'notes.md');
    writeFileSync(log, 'Keep this problem.');
    for (const enabled of [undefined, false, true, false]) {
      await start(enabled);
      for (const name of ['CLAUDE.md', 'AGENTS.md']) {
        const text = readFileSync(join(folder, name), 'utf8');
        if (enabled === true) expect(text).not.toContain('## logs/');
        if (enabled === undefined) expect(text).toContain('## logs/');
      }
    }
    expect(readFileSync(join(folder, 'CLAUDE.md'), 'utf8')).not.toContain('## logs/');
    expect(readFileSync(log, 'utf8')).toBe('Keep this problem.');
    const fresh = join(folder, 'fresh');
    await prepare_agent_home(fresh, role, false, true, false);
    expect(readFileSync(join(fresh, 'AGENTS.md'), 'utf8')).toContain('## logs/');
  }
  // A link without its target must not stop the start.
  symlinkSync('missing.md', join(home, 'AGENTS.md'));
  const starts = {
    worker: 'Write down problems in `logs/`, so that they',
    manager: 'Write each problem in `logs/` the moment that it happens, so that it',
  };
  for (const role of ['worker', 'manager'] as const) {
    const old = `## logs/

${starts[role]} can be found and fixed later. A problem is anything that went badly: a tool that failed, an instruction that was wrong or not clear, work that you had to do again, or time that you lost.

- Keep one Markdown file for each kind of problem. Give the file a name that tells what it holds, for example \`tools.md\`. Make the file when you first need it.
- Add one bullet for each problem. Start the bullet with the date. Tell what went badly, with enough detail for a reader who was not there.
- Add a fix only when the fix is very clear. Record the problem. Do not try to find a solution.
- Add new bullets at the end of the file. Do not change or delete bullets.
${role === 'worker' ? '\nPanels keeps `logs/` when it cleans up the rest of this home.\n' : ''}`;
    const file = join(home, 'CLAUDE.md');
    const router = `# My router\n\n${old}\n## My notes\n\nA line of my own.\n`;
    expect(agent_home_text(role, false, false, true)).not.toContain('## logs/');
    const check = async (label: string, input: string, expected: string) => {
      writeFileSync(file, input);
      for (const start of [1, 2]) {
        await prepare_agent_home(home, role, undefined, false, true);
        expect.soft(readFileSync(file, 'utf8'), `${role} ${label}, start ${start}`).toBe(expected);
      }
    };
    await check('single', router, '# My router\n\n\n## My notes\n\nA line of my own.\n');
    const custom = old.replace('one bullet', 'two bullets');
    const target = join(home, 'missing.md');
    writeFileSync(target, custom);
    await check('repeated', `Before\n${old}Between\n${old}After\n`, 'Before\nBetween\nAfter\n');
    if (role === 'worker') {
      const current = old.replace('Panels keeps', 'Regular Staff keeps');
      await check('mixed', `First\n${old}Second\n${current}Last\n`, 'First\nSecond\nLast\n');
    }
    await check('no notes', old, '');
    await check('spacing', `  Before  \n${old}\tAfter  `, '  Before  \n\tAfter  ');
    await check('edited copy', `${old}${custom}`, custom);
    expect(readFileSync(join(home, 'AGENTS.md'), 'utf8')).toBe(custom);
    rmSync(target);
  }
});

// A text copied from one install's home names that install's owner, machines or projects, and every
// new install then starts with them.
test.each(['manager', 'chief'] as const)(
  'the %s start files fit any install, and are short because each session reads them',
  (role) => {
    const files = starter_rules(role);
    const text = [agent_home_text(role), ...Object.values(files)].join('\n');
    // Each file about the User is named, so The Boss knows what goes in it.
    for (const name of Object.keys(files).filter((one) => one !== 'start-rules.md'))
      expect(agent_home_text(role)).toContain(`\`${name}\``);
    expect(text).toContain('`rules/`');
    expect(text).not.toMatch(/Khushal|Wren|VPS|Mac 1/);
    expect(text.split(/\s+/).length).toBeLessThan(1000);
  },
);
