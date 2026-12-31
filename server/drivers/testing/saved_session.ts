import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { parse_backend_instance_id, parse_driver_kind } from '../core/identity.ts';
import type { DriverManifest } from '../core/manifest.ts';
import type { PrepareSession } from '../../conversation/backends/contracts.ts';
import { create_login_folders } from '../../executor/machine/login_folders/index.ts';
import { prepare_session } from '../../executor/machine/login_folders/saved_session.ts';

/** Use a fresh machine for every resume. Only its files survive. */
export function session_machine(program: string, manifest: DriverManifest) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'saved-chat-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const backend_key = parse_backend_instance_id(program);
  const first = join(root, 'first');
  const restart = () =>
    create_login_folders({
      environment: { HOME: root, [manifest.home!.environment_name]: first },
      platform: 'linux',
      drivers: [{ driver_kind: parse_driver_kind(program), label: program, manifest }],
      executor_root: root,
    });
  const cursor = randomUUID();
  const added = restart().create(program, 'acc_work').home!;

  const for_account =
    (account_id: string, previous_account_id?: string): PrepareSession =>
    (id, format) =>
      prepare_session(
        root,
        restart(),
        { backend_key, account_id, previous_account_id },
        id,
        format,
      );
  return { root, first, added, cursor, for_account, restart };
}
export const lines = (...entries: unknown[]) =>
  entries.map((entry) => JSON.stringify(entry) + '\n').join('');
export const read = (file: string) => readFileSync(file, 'utf8');
