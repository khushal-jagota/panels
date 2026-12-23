import { expect, test } from 'vitest';
import { process_identity } from '../../../../worker_supervision/logic/process_identity.ts';
import { has_worker_job_marker, worker_environment } from './process_arguments.ts';
const label = 'com.panels.worker.test';
function bytes(argv: string[], environment: string[]) {
  const argc = Buffer.alloc(4);
  argc.writeInt32LE(argv.length);
  return Buffer.concat([
    argc,
    Buffer.from('/program\0\0\0' + [...argv, ...environment, ''].join('\0') + '\0'),
  ]);
}
test('only an exact environment entry after argc arguments authorizes a marker', () => {
  const token = 'a'.repeat(32);
  const marker = 'PANELS_WORKER_JOB=com.panels.worker.' + 'b'.repeat(20) + '.' + token;
  const identity = (argv: string[], env: string[]) =>
    process_identity(worker_environment(bytes(argv, env))!, '/machine', new Set([token]), false);
  expect(identity(['/program'], [marker, 'PLAN_ACTOR=chief'])).toMatchObject({
    agent_key: 'chief',
  });
  expect(
    identity(['/program'], [marker, 'PLAN_ACTOR=manager', 'PLAN_MANAGER_ID=m_one']),
  ).toMatchObject({ agent_key: 'manager:m_one' });
  expect(identity(['/program', marker], ['PLAN_TICKET_ID=t_old'])).toBeNull();
  expect(identity(['/program'], [marker, 'PLAN_TICKET_ID=t_old'])).toMatchObject({
    token,
    ticket_id: 't_old',
  });
  expect(
    has_worker_job_marker(
      bytes(['/program', '--test'], ['OTHER=1', `PANELS_WORKER_JOB=${label}`]),
      label,
    ),
  ).toBe(true);
  expect(
    has_worker_job_marker(bytes(['/program', `PANELS_WORKER_JOB=${label}`], ['OTHER=1']), label),
  ).toBe(false);
  expect(
    has_worker_job_marker(bytes(['/program'], [`OTHER=PANELS_WORKER_JOB=${label}`]), label),
  ).toBe(false);
  expect(
    has_worker_job_marker(bytes(['/program'], [`PANELS_WORKER_JOB=${label}-different`]), label),
  ).toBe(false);
});
test('truncated and invalid argc responses grant no marker authority', () => {
  const valid = bytes(['/program'], [`PANELS_WORKER_JOB=${label}`]);
  expect(has_worker_job_marker(valid.subarray(0, valid.length - 2), label)).toBe(false);
  valid.writeInt32LE(-1);
  expect(has_worker_job_marker(valid, label)).toBe(false);
  expect(has_worker_job_marker(Buffer.alloc(3), label)).toBe(false);
});
