// Gap: no other test takes the saved files from the database, through the command that a machine
// gets, into the folder where the agent starts.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { ChangeSignal } from '../core/changes/index.ts';
import { TestClock } from '../core/clock.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { HomeExecutorRegistry } from '../executor/registry.ts';
import { ExecutorPaths } from '../executor/machine/configuration.ts';
import { localize_start } from '../executor/machine/runner/localization.ts';
import { native_fixture_options } from '../executor/machine/testing/runner_fixture.ts';
import type { ChildReference, StartRun } from '../executor/wire.generated.ts';
import { machine_lease_request } from '../machines/fixture.ts';
import { configure_conversation_start, worker_resolve } from '../runtime/conversation_start.ts';
import { create, fixture, fixture_path, now } from '../tests/ticket_fixture.ts';
import { seed_starting_files } from './data.ts';
import { choose_ticket_instructions } from './homes.ts';

test('the first start of a Worker puts the saved files into its Ticket folder, and an older machine refuses it', async () => {
  const database = fixture();
  const db_path = fixture_path(database);
  configure_conversation_start(database, { db_path, workspace_root: dirname(db_path) });
  const registry = new HomeExecutorRegistry(
    database,
    new TestClock(new Date(now * 1000).toISOString()),
    { db_path, changes: new ChangeSignal(), media_signal: new AbortController().signal },
  );
  database.read((sql) => registry.load(sql));
  const { presence, runs } = registry.get(ORIGINAL_MAC_MACHINE_ID)!;
  const root = mkdtempSync(join(tmpdir(), 'first-start-'));
  try {
    await presence.accept_lease(machine_lease_request());
    database.write(seed_starting_files);
    const ticket = create(database, { machine_id: ORIGINAL_MAC_MACHINE_ID });
    choose_ticket_instructions(database, ticket, now);
    const conversation_id = 'conv_first_start';
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,workspace_path_policy,access,created_at) VALUES(?,'codex','model','/','executor_default','full',?)",
        [conversation_id, now],
      );
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', [conversation_id, ticket.id]);
    });
    const { account_id: _account, ...values } = worker_resolve(database, ticket);
    const start = { conversation_id, ...values };
    const child = runs.create({
      resolved_start: start as never,
      event_sink: { async report() {} },
      message_files: null as never,
    });
    await child.start(start as never, { vendor_session_cursor: null });
    const { command_json } = database.read((sql) =>
      sql.get<{ command_json: string }>(
        "SELECT command_json FROM executor_commands WHERE conversation_id=? AND operation='start'",
        [conversation_id],
      )!,
    );
    const command = (
      JSON.parse(command_json) as {
        child_command: { child: ChildReference; arguments: StartRun };
      }
    ).child_command;
    const localized = await localize_start(command.arguments, command.child, 'capability', root, {
      ...native_fixture_options({
        paths: new ExecutorPaths(join(root, 'machine')),
        workspace_home: root,
        native_skill_home: () => ({ path: root, skills_directory: 'skills', skill_form: 'links' }),
        snapshot_directory: root,
        factory: () => () => {
          throw new Error('No native process belongs to localization');
        },
        on_failure: (error) => {
          throw error;
        },
      }),
      event_sink: () => ({ async report() {} }),
    });
    const text = (path: string) => readFileSync(join(localized.workspace_folder, path), 'utf8');
    for (const name of ['CLAUDE.md', 'AGENTS.md'])
      expect(text(name)).toContain('- `stages/implementation.md`: At the stage Implementation\n');
    expect(text('guide/your-job.md')).toContain('You do the one job of your Ticket.');
    expect(text('stages/implementation.md')).toContain('## Implementation');

    const { writes_starting_files: _, ...older } = machine_lease_request();
    await presence.accept_lease(older);
    await expect(child.start(start as never, { vendor_session_cursor: null })).rejects.toThrow(
      'Its machine code cannot write the files with the instructions.',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
