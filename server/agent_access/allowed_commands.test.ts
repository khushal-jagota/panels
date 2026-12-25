import { expect, test } from 'vitest';
import { create_commands } from '../cli/commands.ts';
import { CliCommand, find_command } from '../cli/declarations.ts';
import { asks_first_settings } from '../drivers/claude/runtime/access.ts';
import { ALLOWED_PANELS_COMMANDS } from './allowed_commands.ts';

const leaves = (
  command: CliCommand,
  path: string[] = [],
): { path: string; command: CliCommand }[] =>
  command.commands.length
    ? command.commands.flatMap((child) => leaves(child as CliCommand, [...path, child.name()]))
    : [{ path: path.join(' '), command }];

// Risk: a rule matches the start of a command. A name that is a group, or a new command below an
// allowed name, would run without a question although nobody read its code.
test('each allowed command is one command without an output folder, and a new command asks', () => {
  const root = create_commands({});
  const all = leaves(root);
  for (const allowed of ALLOWED_PANELS_COMMANDS) {
    const covered = all.filter(({ path }) => path === allowed || path.startsWith(`${allowed} `));
    expect(
      covered.map(({ path }) => path),
      allowed,
    ).toEqual([allowed]);
    const names = covered[0]!.command.options.map(({ long }) => long);
    expect(names, allowed).not.toContain('--out');
  }
  expect(new Set(ALLOWED_PANELS_COMMANDS).size).toBe(ALLOWED_PANELS_COMMANDS.length);
  for (const asks of ['api', 'service as', 'ticket preview', 'page preview', 'credential read']) {
    expect(find_command(root, asks.split(' ')), asks).toBeDefined();
    expect(ALLOWED_PANELS_COMMANDS).not.toContain(asks);
  }
});

test('Claude Code takes the allowed commands outside its sandbox and runs no others without a question', () => {
  const { permissions, sandbox } = asks_first_settings(true, '/home/agent');
  expect(sandbox).toMatchObject({ enabled: true, failIfUnavailable: true });
  expect(sandbox!.excludedCommands).toEqual(
    ALLOWED_PANELS_COMMANDS.map((command) => `panels ${command}:*`),
  );
  expect(permissions!.allow).toEqual(sandbox!.excludedCommands!.map((rule) => `Bash(${rule})`));
  // Without a sandbox nothing may say yes to a command by itself.
  expect(asks_first_settings(false, '/home/agent').sandbox).toEqual({ enabled: false });
});
