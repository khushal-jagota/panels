import { expect, test } from 'vitest';
import { command_note } from './commandNote.ts';
import { plain_command } from '../drivers/codex/runtime/asks.ts';

const NOTE = 'If you allow this, the preview opens with your login and can act as you.';

test('a command that opens a preview says what the preview can do', () => {
  const register = 'panels preview register --ticket t_one --port 4000';
  for (const command of [
    register,
    'panels preview prepare --ticket t_one',
    'panels --json preview prepare --ticket t_one',
    'panels --output json preview --json register --port 4000',
    '/home/me/.local/bin/panels preview register --port 4000',
    '"/home/me/Regular Staff/panels" "preview" register --port 4000',
    'cd app && PORT=1 panels preview \\\n  register --port 4000',
    plain_command(`/bin/zsh -lc '${register}'`),
    plain_command(`/bin/bash -lc "cd app && '/opt/panels' preview register"`),
  ])
    expect(command_note(command), command).toBe(NOTE);
  for (const command of [
    null,
    'npm run preview',
    'panels preview show --ticket t_one',
    'panels preview stop --ticket t_one',
    'panels page preview',
    'panels preview show; npm run prepare',
    'panels ticket list --json',
  ])
    expect(command_note(command), String(command)).toBeNull();
});
