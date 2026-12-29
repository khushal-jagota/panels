import { expect, test, vi } from 'vitest';
import { TestClock } from '../core/clock.ts';
import type { TicketCodeRequest, TicketCodeResult } from '../executor/wire.generated.ts';
import { create_project_together } from '../github/projects.ts';
import { ticket_pull_requests } from '../github/pull_requests.ts';
import { readProject } from '../projects/data/index.ts';
import {
  add_project_repository,
  remove_project_repository,
  update_project_repository,
} from '../projects/data/repositories.ts';
import { create, edit, fixture, now, start_step } from '../tests/ticket_fixture.ts';
import { apply } from '../tickets/core/apply.ts';
import { read_ticket_repositories } from '../tickets/data/repositories.ts';
import { ticket_repositories_text } from './repository_text.ts';
import { read_ticket_workspace_repository } from './repository.ts';
import { TicketCodeService } from './ticket_code.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());

function shop() {
  const database = fixture();
  const chosen = ['shop-app', 'shop-server'].map((name) => ({
    full_name: `acme/${name}`,
    default_branch: 'main',
  }));
  const project = database.write((tx) => {
    const { id } = create_project_together(tx, 'Shop', chosen, now);
    const repository_url = 'https://github.com/mira/brain.git';
    add_project_repository(tx, id, { repository_url, ticket_use: 'when_needed' }, now);
    return readProject(tx, id);
  });
  const names = (ticket: { id: string }) =>
    database.read((sql) => read_ticket_repositories(sql, ticket.id)).map(({ name }) => name);
  return { database, project, names };
}

test('a Ticket takes the repositories of its Project once, and a started one keeps them', () => {
  const { database, project, names } = shop();
  const waits = create(database, { project_id: project.id });
  const started = create(database, { project_id: project.id });
  const asked = create(database, { project_id: project.id, repositories: ['Brain'] });
  const plain = create(database, { project_id: 'project_vylo' });
  start_step(database, started.id);
  expect([waits, started, asked, plain].map(names)).toEqual([
    ['shop-server'],
    ['shop-server'],
    ['shop-server', 'brain'],
    [],
  ]);
  expect(() => create(database, { project_id: project.id, repositories: ['wiki'] })).toThrow(
    'has no wiki to add',
  );
  // From now on for every Ticket. The one that runs has its checkouts, so it does not change.
  database.write((tx) => {
    const brain = project.repositories.at(-1)!;
    const repository = update_project_repository(tx, project.id, brain.id, {
      ticket_use: 'every_ticket',
    });
    apply(tx, 'project_repository_given', project.id, { repository, now });
  });
  expect([waits, started].map(names)).toEqual([['shop-server', 'brain'], ['shop-server']]);
  // One that no machine can clone must not hold the Tickets that still wait.
  database.write((tx) => {
    const { name } = remove_project_repository(tx, project.id, project.repositories[1]!.id, now);
    apply(tx, 'project_repository_taken', project.id, { name, now });
  });
  expect([waits, started].map(names)).toEqual([['brain'], ['shop-server']]);
  edit(database, waits, { project_id: 'project_vylo' });
  expect(names(waits)).toEqual([]);

  // A move keeps the last known work of a repository that the machine could not prove.
  const further = (published_branch: string, published_revision: string) => [
    { name: 'shop-server', published_branch, published_revision },
  ];
  const move = (proof: { further?: ReturnType<typeof further> }) =>
    database.write((tx) =>
      apply(tx, 'move', started.id, {
        machine_id: started.machine_id,
        proof: { published_branch: null, published_revision: null, ...proof },
        now,
      }),
    );
  move({ further: further('ticket/x', 'a'.repeat(40)) });
  move({});
  expect(database.read((sql) => read_ticket_workspace_repository(sql, started.id))).toMatchObject({
    name: 'shop-app',
    further: further('ticket/x', 'a'.repeat(40)),
  });
  // Workers of a Project with one repository read exactly what they read before.
  const text = (ticket: typeof plain) =>
    database.read((sql) => ticket_repositories_text(sql, ticket));
  expect(text(plain)).toBe('');
  expect(text(started)).toContain('- shop-server: the folder shop-server/.');
  expect(text(started)).toContain('The Project also has: brain.');
});

test('the Code of a Ticket shows each repository, and one that cannot come leaves again', async () => {
  const { database, project, names } = shop();
  const ticket = create(database, { project_id: project.id });
  const pull_request = (
    repository: string,
    head: string,
    headRefName = `ticket/${ticket.id}-x`,
  ) => ({
    number: 1,
    title: 'Work',
    url: `https://github.com/${repository}/pull/1`,
    state: 'OPEN',
    isDraft: false,
    additions: 3,
    deletions: 1,
    baseRefName: 'main',
    headRefName,
    repository: { nameWithOwner: repository },
    headRepository: { nameWithOwner: head },
  });
  const nodes = [
    pull_request('acme/shop-app', 'acme/shop-app'),
    // The copy of a repository whose pull request goes to the original, and a clone of the Worker.
    pull_request('original/brain', 'mira/brain'),
    pull_request('acme/wiki', 'acme/wiki'),
    pull_request('acme/shop-app', 'acme/shop-app', `ticket/${ticket.id}9-other`),
  ];
  const answers: Record<TicketCodeRequest['operation'], TicketCodeResult | null> = {
    prepare: { error: 'Cannot clone it', checkouts: [], pull_requests: null },
    read: {
      error: null,
      checkouts: [
        { name: 'shop-app', unpushed_files: 2 },
        { name: 'shop-server', unpushed_files: 0 },
      ],
      pull_requests: null,
    },
  };
  const ask_ticket_code = vi.fn(
    async (_machine: string, request: TicketCodeRequest) => answers[request.operation],
  );
  const code = new TicketCodeService(
    database,
    clock,
    { ask_ticket_code },
    {
      pull_requests: async (id) =>
        ticket_pull_requests(id, JSON.stringify({ data: { search: { nodes } } })),
    },
  );
  code.read(ticket.id);
  await vi.waitFor(() => expect(code.read(ticket.id).repositories).toHaveLength(4));
  const shape = () =>
    code
      .read(ticket.id)
      .repositories.map((item) => [
        item.name,
        item.state,
        item.unpushed_files,
        item.pull_requests.length,
      ]);
  expect(shape()).toEqual([
    ['shop-app', 'ready', 2, 1],
    ['shop-server', 'ready', 0, 0],
    ['brain', 'ready', null, 1],
    ['wiki', 'ready', null, 1],
  ]);

  expect(code.add(ticket.id, 'Brain', true).repositories.at(-2)).toMatchObject({
    name: 'brain',
    state: 'getting',
  });
  await vi.waitFor(() =>
    expect(code.read(ticket.id).addable).toEqual([{ name: 'brain', failure: 'Cannot clone it' }]),
  );
  // With it, the next start of the Worker would fail too.
  expect(names(ticket)).toEqual(['shop-server']);
  answers.prepare = null;
  code.add(ticket.id, 'brain', false);
  await vi.waitFor(() => expect(shape()[2]).toEqual(['brain', 'waiting', null, 1]));
  answers.prepare = { error: null, checkouts: [], pull_requests: null };
  code.add(ticket.id, 'brain', false);
  await vi.waitFor(() => expect(shape()[2]).toEqual(['brain', 'ready', null, 1]));
  expect(code.read(ticket.id).addable).toEqual([]);
  // Only a Worker that did not ask for it hears of it.
  expect(
    ask_ticket_code.mock.calls.flatMap(([, { operation, notice, repository }]) =>
      operation === 'prepare'
        ? [[Boolean(notice), ...repository.further!.map(({ name }) => name)]]
        : [],
    ),
  ).toEqual([
    [true, 'brain'],
    [false, 'brain'],
    [false, 'brain'],
  ]);

  // The machine has a checkout of all but one: the first start did not know of it yet.
  const late = create(database, { project_id: project.id });
  code.add(late.id, 'brain', true);
  ask_ticket_code.mockClear();
  code.read(late.id);
  await vi.waitFor(() =>
    expect(ask_ticket_code.mock.calls.map(([, { operation }]) => operation)).toContain('prepare'),
  );
  expect(code.remove(late.id, 'Brain').addable).toEqual([{ name: 'brain', failure: null }]);
});
