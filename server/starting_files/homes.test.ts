import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { prepare_agent_home } from '../agent_homes/agent_home.ts';
import type { Database } from '../core/database/contracts.ts';
import { read_canonical_skill_snapshot } from '../executor/data/skills.ts';
import { seed_machine_lease } from '../machines/fixture.ts';
import { configure_conversation_start, worker_resolve } from '../runtime/conversation_start.ts';
import { loadConfig } from '../core/config.ts';
import {
  compose_worker_step_prompt,
  worker_step_memory_loss_prompt,
} from '../runtime/logic/worker_step_prompt.ts';
import { apply } from '../tickets/core/apply.ts';
import type { Ticket } from '../tickets/contracts.ts';
import { create, fixture, fixture_path, read } from '../tests/ticket_fixture.ts';
import { remove_starting_file, seed_starting_files, write_starting_file } from './data.ts';
import {
  choose_ticket_instructions,
  read_stages_in_files,
  supervisor_starting_home,
  ticket_starting_home,
} from './homes.ts';

const files_in = (home: string): string[] =>
  readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(home.length + 1))
    .sort();
const text_in = (home: string, path: string) => readFileSync(join(home, path), 'utf8');
function test_home(): { database: Database; home: string } {
  const database = fixture();
  configure_conversation_start(
    database,
    loadConfig(undefined, {
      REGULAR_STAFF_DB_PATH: fixture_path(database),
      REGULAR_STAFF_TEST_MODE: '1',
    }),
  );
  return { database, home: mkdtempSync(join(tmpdir(), 'starting-home-')) };
}
const resolved_text = (database: Database, ticket: Ticket) =>
  worker_resolve(database, ticket).role_materials.role_text;

test('a new Worker finds its instructions and each of its stages as files, and no message repeats them', async () => {
  const { database, home } = test_home();
  try {
    const ticket = create(database);
    database.write((tx) => {
      seed_starting_files(tx);
      seed_machine_lease(tx, ticket.machine_id);
      const boats = { read_when: 'Before you go to sea', text: 'Count the boats.\n' };
      write_starting_file(
        tx,
        { file_set: 'worker-type:coding', path: 'guide/boats.md', ...boats },
        1,
      );
    });
    expect(resolved_text(database, ticket)).toContain('name: "panels-worker"');
    choose_ticket_instructions(database, ticket, 1);
    const role = resolved_text(database, ticket);
    expect(role).toContain('Your instructions stand in your home folder');
    expect(role).not.toMatch(/name: "panels|\[Ticket workflow guidance\]/);
    const skills = database.read((sql) =>
      read_canonical_skill_snapshot(sql, { kind: 'ticket', id: ticket.id }, null),
    );
    expect(skills.required_skill_names).toEqual([]);
    const names = skills.sources.map((source) => source.skill_name);
    expect(names).toContain('panels-ticket-creation');
    for (const name of ['panels', 'panels-worker', 'panels-worker-coding'])
      expect(names).not.toContain(name);

    const starting_home = () =>
      database.read((sql) => ticket_starting_home(sql, ticket.id)) ?? undefined;
    await prepare_agent_home(home, 'worker', true, true, false, starting_home());
    const stages = ticket.workflow.stages.filter((stage) => !stage.is_terminal);
    const found = files_in(home);
    expect(found).toEqual(
      expect.arrayContaining(['AGENTS.md', 'CLAUDE.md', 'guide/boats.md', 'guide/your-job.md']),
    );
    expect(found.filter((path) => path.startsWith('stages/'))).toHaveLength(stages.length + 1);
    const map = text_in(home, 'CLAUDE.md');
    expect(text_in(home, 'AGENTS.md')).toBe(map);
    expect(map).toContain('- `guide/boats.md`: Before you go to sea\n');
    expect(map).toMatch(/shell on this Mac is zsh[\s\S]*## logs\//);
    for (const [, path] of map.matchAll(/^- `([^`]+\.md)`: /gm)) expect(found).toContain(path);

    const prompts = (now: Ticket) => {
      const stages_in_files = database.read((sql) => read_stages_in_files(sql, now.id));
      return [
        compose_worker_step_prompt(now, {
          worker_type_definition: now.workflow,
          stages_in_files,
        }).model_text,
        worker_step_memory_loss_prompt(now, false, '', stages_in_files),
      ];
    };
    const current = stages.find(({ id }) => id === ticket.stage)!;
    for (const prompt of prompts(read(database, ticket.id))) {
      const path = /stand in `(stages\/[^`]+)`/.exec(prompt)![1]!;
      expect(text_in(home, path)).toContain(current.instructions.trim());
      expect(prompt).not.toMatch(/panels-worker|workflow guide/);
    }
    // Risk: the Worker follows an old file after somebody changed the stage.
    const changed = {
      ...ticket,
      workflow: {
        ...ticket.workflow,
        stages: ticket.workflow.stages.map((stage) =>
          stage.id === ticket.stage ? { ...stage, instructions: 'Do it at low tide.' } : stage,
        ),
      },
    };
    for (const prompt of prompts(changed)) {
      expect(prompt).toContain('Read them with staff ticket show workflow.');
      expect(prompt).not.toContain('stand in `stages/');
    }

    // A later edit, and a file that the Worker changed or took out, stay as they are.
    writeFileSync(join(home, 'guide/boats.md'), 'My own count.');
    rmSync(join(home, 'guide/writing.md'));
    database.write((tx) =>
      write_starting_file(
        tx,
        { file_set: 'worker', path: 'guide/new.md', read_when: '', text: 'New.\n' },
        2,
      ),
    );
    await prepare_agent_home(home, 'worker', true, true, false, starting_home());
    expect(text_in(home, 'guide/boats.md')).toBe('My own count.');
    expect(files_in(home)).not.toContain('guide/new.md');
    expect(files_in(home)).not.toContain('guide/writing.md');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a Ticket keeps its skills if it started before, if its machine is older, or if there is no set', () => {
  const { database, home } = test_home();
  rmSync(home, { recursive: true });
  const in_files = (ticket: Ticket) => {
    choose_ticket_instructions(database, ticket, 1);
    return database.read((sql) => read_stages_in_files(sql, ticket.id)) !== null;
  };
  const started = create(database);
  database.write((tx) => {
    seed_machine_lease(tx, started.machine_id);
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,workspace_path_policy,access,created_at) VALUES('conv_started','codex','model','/','executor_default','full',1)",
    );
    apply(tx, 'conversation_started', started.id, {
      conversation_id: 'conv_started',
      backend: 'codex',
      model: 'model',
      reasoning_effort: null,
      now: 1,
    });
  });
  const fresh = create(database);
  expect(in_files(fresh)).toBe(false);
  database.write(seed_starting_files);
  expect(in_files(fresh)).toBe(true);
  expect(in_files(started)).toBe(false);
  database.write((tx) =>
    tx.run(
      "UPDATE machine_presence SET lease_json=json_remove(lease_json,'$.writes_starting_files')",
    ),
  );
  expect(in_files(fresh)).toBe(false);
});

test.each(['manager', 'chief'] as const)(
  'a new %s home starts with its set, and an empty set leaves the texts of the program',
  async (kind) => {
    const { database, home } = test_home();
    try {
      const starting_home = () => database.read((sql) => supervisor_starting_home(sql, kind));
      expect(starting_home()).toBeNull();
      database.write(seed_starting_files);
      database.write((tx) => remove_starting_file(tx, kind, 'guide/files.md'));
      await prepare_agent_home(home, kind, false, true, true, starting_home()!);
      expect(files_in(home)).toEqual(
        expect.arrayContaining(['guide/supervise-tickets.md', 'rules/start-rules.md']),
      );
      const map = text_in(home, 'CLAUDE.md');
      expect(map).toContain('- `guide/your-job.md`: At the start\n');
      expect(map).not.toContain('guide/files.md');
      expect(map).not.toContain('panels-');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

test('a starting file never leaves the home', async () => {
  const { home } = test_home();
  try {
    await expect(
      prepare_agent_home(home, 'manager', false, true, true, {
        instructions: 'Read.',
        files: [{ path: 'guide/../../out.md', text: 'Out.' }],
      }),
    ).rejects.toThrow('leads out of the home');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
