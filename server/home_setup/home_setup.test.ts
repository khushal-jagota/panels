import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { AreaServices } from '../core/authority/register.ts';
import { createDatabase } from '../core/database/index.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { read_launch_defaults } from '../managers/data.ts';
import { read_chief_settings } from '../worker_settings/service.ts';
import { read_definitions } from '../worker_types/store.ts';
import { finish_home_setup, read_home_setup } from './data.ts';
import { choose_agent } from './service.ts';

// Risk: a home in use opens in the setup after an update, or a person who signs in to one agent
// gets staff that run on another.
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function new_home(): string {
  const root = mkdtempSync(join(tmpdir(), 'panels-home-setup-'));
  roots.push(root);
  const path = join(root, 'planning.db');
  execFileSync(process.execPath, [
    new URL('../installation/database_main.ts', import.meta.url).pathname,
    path,
  ]);
  return path;
}

test('only a new home has a setup, until it is finished', () => {
  const path = new_home();
  expect(read_home_setup(path)).toEqual({ unfinished_step: 'agents' });
  finish_home_setup(path);
  finish_home_setup(path);
  expect(read_home_setup(path)).toEqual({ unfinished_step: null });
});

test('the chosen agent runs The Boss, new Managers and each Worker type whose agent is not ready', () => {
  const path = new_home();
  const database = createDatabase(path);
  try {
    const services = {
      database,
      clock: { nowUnix: () => 1 },
      config: { db_path: path },
    } as unknown as AreaServices;
    const card = (backend_key: string, status: string, models: string[], default_model: string) =>
      database.write((tx) =>
        tx.run(
          'INSERT INTO machine_backend_snapshots(machine_id,backend_key,snapshot_json) VALUES(?,?,?)',
          [
            HOME_MACHINE_ID,
            backend_key,
            JSON.stringify({
              backend_key,
              installed: true,
              identity: { status, account_label: null, detail: null, login_command: null },
              available_models: models.map((model_id) => ({ model_id, resolved_model_id: null })),
              default_model_id: default_model,
            }),
          ],
        ),
      );
    card('codex', 'unauthenticated', ['a-model'], 'a-model');
    card('claude', 'authenticated', ['b-model'], 'b-model');
    // This agent names a default that its account cannot use.
    card('opencode', 'unknown', ['free-model'], 'refused-model');

    expect(() => choose_agent(services, 'codex', '')).toThrow('This agent is not ready yet.');
    choose_agent(services, 'opencode', '');

    const chosen = {
      employee_backend: 'opencode',
      employee_launch_model: 'free-model',
      employee_launch_reasoning_effort: null,
    };
    expect(database.read(read_chief_settings).launch_defaults).toEqual(chosen);
    expect(database.read(read_launch_defaults)).toEqual(chosen);
    const agents = () =>
      new Map(
        database
          .read(read_definitions)
          .map(({ worker_type, worker_profile: { default_backend, default_model } }) => [
            worker_type,
            [default_backend, default_model],
          ]),
      );
    expect(agents().get('coding')).toEqual(['opencode', 'free-model']);
    expect(agents().get('research')).toEqual(['claude', '']);

    // A second choice reaches the types that the first one changed, and no others.
    choose_agent(services, 'opencode', 'other-model');
    expect(agents().get('coding')).toEqual(['opencode', 'other-model']);
    expect(agents().get('research')).toEqual(['claude', '']);
  } finally {
    database.close();
  }
});
