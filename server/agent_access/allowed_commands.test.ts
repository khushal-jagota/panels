import { expect, test } from 'vitest';
import { create_commands } from '../cli/commands.ts';
import { CliCommand, find_command } from '../cli/declarations.ts';
import { asks_first_settings } from '../drivers/claude/runtime/access.ts';
import { ALLOWED_PANELS_COMMANDS, asks_first_note } from './allowed_commands.ts';

const leaves = (
  command: CliCommand,
  path: string[] = [],
): { path: string; command: CliCommand }[] =>
  command.commands.length
    ? command.commands.flatMap((child) => leaves(child as CliCommand, [...path, child.name()]))
    : [{ path: path.join(' '), command }];

/**
 * Somebody read what each of these does: none writes a file. Before you add one, make sure that it
 * does not either. With such an option, the command cannot be allowed.
 */
const READ_OPTIONS = [
  '--account <NAME>',
  '--after <INTEGER>',
  '--all',
  '--archived',
  '--auth-kind <CHOICE>',
  '--backend <BACKEND>',
  '--backlog',
  '--before <DATE>',
  '--before <INTEGER>',
  '--body-file <FILE>',
  '--by <TICKET_ID>',
  '--card <FILE>',
  '--ceiling <STAGE>',
  '--chief',
  '--clear',
  '--cursor <TOKEN>',
  '--date <TEXT>',
  '--decision',
  '--done',
  '--every <MINUTES>',
  '--exclude-stage <STAGE>',
  '--expected-revision <INTEGER>',
  '--field <NAME>',
  '--file <FILE>',
  '--file <PATH>',
  '--file-field <NAME>',
  '--for <WHAT>',
  '--from <ROLE>',
  '--header-name <TEXT>',
  '--help-text <TEXT>',
  '--help-url <TEXT>',
  '--holder <HOLDER>',
  '--id <ID>',
  '--input-json <FILE>',
  '--json',
  '--kickoff-title <TEXT>',
  '--kind <KIND>',
  '--limit <INTEGER>',
  '--machine-id <ID>',
  '--machine-id <MACHINE_ID>',
  '--manager <MANAGER_ID>',
  '--memory <JSON>',
  '--message <TEXT>',
  '--mode <CHOICE>',
  '--model <MODEL>',
  '--name <TEXT>',
  '--needs <NEED>',
  '--note <TEXT>',
  '--offset <INTEGER>',
  '--owner',
  '--previous',
  '--project <TEXT>',
  '--project-id <TEXT>',
  '--proposal-id <INTEGER>',
  '--provider <TEXT>',
  '--query <TEXT>',
  '--read-note <NUMBER>',
  '--reason <TEXT>',
  '--reasoning-effort <TEXT>',
  '--replace-id <TEXT>',
  '--request-id <UUID>',
  '--script <FILE>',
  '--search <TEXT>',
  '--settled',
  '--since <DATE>',
  '--sort <ORDER>',
  '--source-id <TEXT>',
  '--stage <STAGE>',
  '--ticket <TICKET_ID>',
  '--title <TEXT>',
  '--to <REVIEWER>',
  '--tool <NAME>',
  '--unblocked',
  '--urgent',
  '--use <TEXT>',
  '--value <TEXT>',
  '--worker-type <TEXT>',
];
// Risk: a rule matches the start of a command. A name that is a group, or a new command below an
// allowed name, would run without a question although nobody read its code.
test('each allowed command is one command that writes no file, Claude Code runs it, and a new command asks', () => {
  const root = create_commands({});
  const all = leaves(root);
  for (const allowed of ALLOWED_PANELS_COMMANDS) {
    const covered = all.filter(({ path }) => path === allowed || path.startsWith(`${allowed} `));
    expect(
      covered.map(({ path }) => path),
      allowed,
    ).toEqual([allowed]);
    for (const { flags } of covered[0]!.command.options)
      expect(READ_OPTIONS, `${allowed} ${flags}`).toContain(flags);
  }
  expect(new Set(ALLOWED_PANELS_COMMANDS).size).toBe(ALLOWED_PANELS_COMMANDS.length);
  for (const asks of ['api', 'service as', 'ticket preview', 'page preview', 'credential read']) {
    expect(find_command(root, asks.split(' ')), asks).toBeDefined();
    expect(ALLOWED_PANELS_COMMANDS).not.toContain(asks);
  }

  // Claude Code takes them outside its sandbox and runs no others without a question.
  for (const ready of [false, true]) {
    const word = ready ? 'staff' : 'panels';
    expect(asks_first_note(ready)).toContain('`' + word + '` command');
    expect(
      asks_first_settings(true, '/home/agent', ready).autoMode?.hard_deny?.join(' '),
    ).toContain('`' + word + '` command');
  }
  const fallback = asks_first_settings(true, '/home/agent');
  expect(fallback.sandbox!.excludedCommands).toEqual(
    ALLOWED_PANELS_COMMANDS.map((command) => `panels ${command}:*`),
  );
  expect(fallback.permissions!.allow).toEqual(
    fallback.sandbox!.excludedCommands!.map((rule) => `Bash(${rule})`),
  );
  const { permissions, sandbox } = asks_first_settings(true, '/home/agent', true);
  expect(sandbox).toMatchObject({ enabled: true, failIfUnavailable: true });
  expect(sandbox!.excludedCommands).toEqual(
    ALLOWED_PANELS_COMMANDS.flatMap((command) => [`panels ${command}:*`, `staff ${command}:*`]),
  );
  expect(permissions!.allow).toEqual(sandbox!.excludedCommands!.map((rule) => `Bash(${rule})`));
  // Without a sandbox nothing may say yes to a command by itself.
  expect(asks_first_settings(false, '/home/agent').sandbox).toEqual({ enabled: false });
});
