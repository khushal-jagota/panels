import { add_account, add_first_accounts } from '../agent_accounts/index.ts';
import { OWNER } from '../core/contracts.ts';
import { seed_card } from '../conversation/account_readings/fixture.ts';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import type { AreaServices } from '../core/authority/register.ts';
import { createDatabase } from '../core/database/index.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { read_launch_defaults } from '../managers/data.ts';
import type { Config } from '../core/config.ts';
import { initialize_worker_settings } from '../worker_settings/startup.ts';
import { read_chief_settings, update_worker_launch_defaults } from '../worker_settings/service.ts';
import { seed_shipped_worker_types } from '../worker_types/shipped.ts';
import { read_definitions } from '../worker_types/store.ts';
import {
  finish_home_setup,
  read_home_setup,
  read_note,
  save_types_with_chosen_agent,
} from './data.ts';
import { FirstTaskSender } from './first_task.ts';
import { add_packages, choose_agent } from './service.ts';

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

test('only a new home has a setup, and no Worker types come back at a start', () => {
  const path = new_home();
  const database = createDatabase(path);
  try {
    initialize_worker_settings(database, { db_path: path } as Config);
    expect(database.read(read_definitions)).toEqual([]);
  } finally {
    database.close();
  }
  expect(read_home_setup(path)).toEqual({ unfinished_step: 'agents' });
  finish_home_setup(path, null);
  finish_home_setup(path, 'too late');
  expect(read_home_setup(path)).toEqual({ unfinished_step: null });
});

test('the chosen agent runs The Boss, new Managers and each Worker type whose agent is not ready', async () => {
  const path = new_home();
  const database = createDatabase(path);
  try {
    database.write(seed_shipped_worker_types);
    const services = {
      database,
      clock: { nowUnix: () => 1 },
      config: { db_path: path },
    } as unknown as AreaServices;
    const card = (
      backend_key: string,
      status: 'authenticated' | 'unauthenticated' | 'unknown',
      models: string[],
      default_model: string,
    ) =>
      database.write((tx) =>
        seed_card(tx, HOME_MACHINE_ID, backend_key, {
          installed: true,
          identity: { status },
          available_models: models.map((model_id) => ({ model_id, resolved_model_id: null })),
          default_model_id: default_model,
        }),
      );
    card('codex', 'unauthenticated', ['a-model'], 'a-model');
    card('claude', 'authenticated', ['b-model'], 'b-model');
    // This agent names a default that its account cannot use.
    card('opencode', 'unknown', ['free-model'], 'refused-model');

    choose_agent(services, 'opencode', '');

    const chosen = {
      employee_backend: 'opencode',
      employee_launch_model: 'free-model',
      employee_launch_reasoning_effort: null,
    };
    const saved = { ...chosen, employee_account_id: 'opencode' };
    expect(database.read(read_chief_settings).launch_defaults).toEqual(saved);
    expect(database.read(read_launch_defaults)).toEqual(saved);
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

    // The types of a package follow the same rule, also after a third choice.
    await add_packages(services, ['coding'], OWNER);
    expect(agents().get('coder')).toEqual(['opencode', 'other-model']);
    choose_agent(services, 'opencode', 'free-model');
    expect(agents().get('coder')).toEqual(['opencode', 'free-model']);
    expect(agents().get('designer')).toEqual(['claude', '']);

    // The server stopped before the mark, or the page lost the answer. The same Add repairs it.
    save_types_with_chosen_agent(path, []);
    await add_packages(services, ['coding'], OWNER);
    choose_agent(services, 'opencode', 'other-model');
    expect(agents().get('coder')).toEqual(['opencode', 'other-model']);

    // The person gives one type another model, and it stays.
    const own_choice = {
      ...chosen,
      employee_launch_model: 'my-model',
      edited_from: { ...chosen, employee_launch_model: 'other-model' },
    };
    update_worker_launch_defaults(database, 'coder', own_choice, 1);
    choose_agent(services, 'opencode', 'free-model');
    expect(agents().get('coder')).toEqual(['opencode', 'my-model']);
    expect(agents().get('debugger')).toEqual(['opencode', 'free-model']);

    database.write((tx) => add_first_accounts(tx, 0));
    const second = database.write((tx) =>
      add_account(tx, { program: 'claude', name: 'Studio', now: 1 }),
    );
    expect(() => choose_agent(services, 'claude', '')).toThrow('Choose an account');
    choose_agent(services, 'claude', '', second.account_id);
    expect(database.read(read_chief_settings).launch_defaults.employee_account_id).toBe(
      second.account_id,
    );
    expect(database.read(read_launch_defaults).employee_account_id).toBe(second.account_id);
  } finally {
    database.close();
  }
});

// Risk: the server stops between the send and the end of the note, and The Boss does the first task
// a second time.
test('a first task that is in the record is not sent again', async () => {
  const path = new_home();
  finish_home_setup(path, 'Find the best week for our summer fair');
  const { message_id } = read_note(path)!.first_task!;
  const database = createDatabase(path);
  try {
    database.write((tx) =>
      tx.run(
        "INSERT INTO messages(message_id,recipient_kind,recipient_id,target,state,attempt_id) VALUES(?,'chief','chief','{}','delivered','a')",
        [message_id],
      ),
    );
    const conversationSystem = new Proxy({}, { get: () => expect.fail('It was sent again.') });
    new FirstTaskSender({
      database,
      conversationSystem,
      config: { db_path: path },
    } as unknown as AreaServices).wake();
    await vi.waitFor(() => expect(read_note(path)).toBeNull());
  } finally {
    database.close();
  }
});
