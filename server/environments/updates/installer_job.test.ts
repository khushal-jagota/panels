import { expect, test } from 'vitest';
import { loaded_job_ended } from './darwin/logic/launchd.ts';
import { installer_unit_ended } from './installation_command.ts';

// Risk: a job that still waits for its start reads as ended, and a slow computer loses its update.
test.each([
  ['ActiveState=inactive\nJob=812\n', false],
  ['ActiveState=failed\nJob=812\n', false],
  ['ActiveState=activating\n', false],
  ['ActiveState=active\n', false],
  ['', false],
  ['ActiveState=inactive\nJob=\n', true],
  ['ActiveState=failed\n', true],
])('systemd: %j', (properties, ended) => expect(installer_unit_ended(properties)).toBe(ended));

test.each([
  ['not running', '(never exited)', false],
  ['spawn scheduled', '0', false],
  ['running', '2', false],
  ['not running', '2', true],
  ['not running', '78: EX_CONFIG', true],
])('launchd: %s, %s', (state, code, ended) =>
  expect(loaded_job_ended(`job = {\n\tstate = ${state}\n\tlast exit code = ${code}\n}\n`)).toBe(
    ended,
  ),
);
