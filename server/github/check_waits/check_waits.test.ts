/**
 * Gap: no other test reads the answer of GitHub about checks. A false green merges broken code, and
 * a lost wait lets an agent sleep for ever.
 */
import { expect, test } from 'vitest';
import { create as create_ticket, fixture } from '../../tests/ticket_fixture.ts';
import type { Principal, RequestContext } from '../../core/contracts.ts';
import type { Clock } from '../../core/clock.ts';
import { claim_notice_submission, notice_recipients } from '../../needs/data.ts';
import type { NoticeRecipient } from '../../needs/contracts.ts';
import type { ProgramAction } from '../../connections/contracts.ts';
import { HomeGitHubAccess } from '../access.ts';
import type { GitHubAccessRuntime } from '../access.ts';
import type { GitHubAnswer, GitHubCall } from '../client.ts';
import { CheckWaits } from './index.ts';
import { conversations_waiting_for_checks } from './waiting.ts';

const SHOP = 'https://github.com/Acorn-Books/Shop/pull/7';
const run = (
  name: string,
  conclusion: string | null,
  startedAt: string | null = '1',
  event = 'push',
) => ({
  name,
  status: conclusion === null ? 'QUEUED' : 'COMPLETED',
  conclusion,
  startedAt,
  checkSuite: { app: null, workflowRun: { event, workflow: { name: 'Tests' } } },
  isRequired: false,
});
const pull = (checks: ReturnType<typeof run>[], other: Record<string, unknown> = {}) => ({
  state: 'OPEN',
  isDraft: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  headRefOid: 'a'.repeat(40),
  baseRefName: 'main',
  baseRef: { refUpdateRule: null },
  commits: {
    nodes: [
      {
        commit: {
          statusCheckRollup: { contexts: { totalCount: checks.length, nodes: checks } },
        },
      },
    ],
  },
  ...other,
});

function start() {
  const db = fixture();
  db.write((tx) =>
    tx.run(
      `INSERT INTO connection_accounts(account_id,service,service_name,connector_service,name,auth_type,permission,state,created_at,updated_at)
      VALUES('one','github','GitHub','github','mira','short_code','none','active',1,1)`,
    ),
  );
  const home = {
    now: 1000,
    /** The pull request that GitHub shows, or a whole other answer. */
    shows: pull([]) as ReturnType<typeof pull> | Partial<GitHubAnswer>,
    required: ['server', 'web'],
    questions: 0,
  };
  const call = async (_login: string, { path, body }: GitHubCall): Promise<GitHubAnswer> => {
    const answer = (value: unknown) => ({ status: 200, text: JSON.stringify(value), headers: {} });
    if (path.startsWith('/repos/'))
      return answer([
        {
          type: 'required_status_checks',
          parameters: { required_status_checks: home.required.map((context) => ({ context })) },
        },
      ]);
    home.questions++;
    if (!('commits' in home.shows)) return { ...answer({}), ...home.shows };
    const { query } = JSON.parse(body!) as { query: string };
    const names = [...query.matchAll(/(p\d+): repository/g)].map(([, name]) => name!);
    return answer({
      data: Object.fromEntries(names.map((name) => [name, { pullRequest: home.shows }])),
    });
  };
  const github = new HomeGitHubAccess(db, {
    client: { call, access: async () => ({ push: true }) },
    connections: {
      use: async (
        _ctx: unknown,
        action: ProgramAction,
        act: (login: string) => Promise<{ value: unknown }>,
      ) => ({ state: 'done', value: (await act(action.account_id)).value }),
    },
  } as unknown as GitHubAccessRuntime);
  const boot = () =>
    new CheckWaits({
      ...{ database: db, github },
      clock: { nowUnix: () => home.now } as Clock,
      write_admission: { lease: () => ({ admitted: true, release() {} }) },
    });
  let waits = boot();
  const context = (principal: Principal): RequestContext => ({ principal, conversationId: 'talk' });
  return {
    ...{ db, home },
    wait: (principal: Principal) => waits.wait(context(principal), SHOP),
    async look(seconds = 60) {
      home.now += seconds;
      waits.poll();
      await waits.settled();
    },
    restart() {
      waits = boot();
    },
    /** What each agent hears now. */
    heard: () =>
      db.write((tx) =>
        notice_recipients(tx, { now: home.now }).map((recipient: NoticeRecipient) => {
          const { message } = claim_notice_submission(tx, recipient, { now: home.now })!;
          tx.run("DELETE FROM needs WHERE state='in_flight'");
          return `${recipient.kind}: ${/^- (.*)$/m.exec(message)![1]}`;
        }),
      ),
  };
}
const AT = 'on commit aaaaaaaaa.';
const URL = SHOP.toLowerCase();
const CHIEF: Principal = { kind: 'chief', id: 'chief' };

test('one question wakes each agent once, after a restart too, and only for a sure result', async () => {
  const { db, home, wait, look, restart, heard } = start();
  const worker: Principal = { kind: 'ticket', id: create_ticket(db).id };
  const green = [run('server', 'SUCCESS'), run('web', 'SUCCESS')];
  // A required check that GitHub does not show yet is no green.
  home.shows = pull([run('server', 'SUCCESS')]);
  expect(await wait(CHIEF)).toBeNull();
  expect(await wait(worker)).toBeNull();
  // The screens show both as working from here to the result.
  db.write((tx) => {
    tx.run("UPDATE tickets SET conversation_id='worker' WHERE id=?", [worker.id]);
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','boss')");
  });
  const waiting = () =>
    db.read((sql) => [...conversations_waiting_for_checks(sql, ['boss', 'worker', 'other'])]);
  expect(waiting().sort()).toEqual(['boss', 'worker']);
  await look();
  await look();
  expect(heard()).toEqual([]);
  // An older cancelled run stands beside the new one. GitHub shows this after an edit.
  home.shows = pull([run('web', 'CANCELLED', '0'), ...green]);
  await look();
  expect(heard()).toEqual([]);
  restart();
  const before = home.questions;
  await look();
  expect(home.questions - before).toBe(1);
  expect(heard().sort()).toEqual([
    `chief: ${URL}: All required checks passed ${AT}`,
    `ticket: ${URL}: All required checks passed ${AT}`,
  ]);
  expect(waiting()).toEqual([]);
  await look();
  expect(heard()).toEqual([]);
  expect(home.questions - before).toBe(1);
  // Green at the start can be about the commit before a push, also when the next look comes at once.
  expect(await wait(worker)).toBeNull();
  await look(1);
  expect(heard()).toEqual([]);
  home.shows = pull([run('server', 'FAILURE'), run('web', null, null)]);
  await look();
  // The Worker waits again before it hears that. The old result does not arrive any more.
  home.shows = pull([run('server', null, null)]);
  expect(await wait(worker)).toBeNull();
  expect(heard()).toEqual([]);
  home.shows = pull([run('server', 'FAILURE'), run('web', null, null)]);
  await look();
  expect(heard()).toEqual([`ticket: ${URL}: Failed: “server” ${AT}`]);
  expect(await wait(worker)).toBe(`Failed: “server” ${AT}`);
  // A branch without rules counts every check, and one that still finds out has no result.
  home.required = [];
  home.shows = pull([run('lint', 'SUCCESS')], { mergeable: 'UNKNOWN' });
  expect(await wait(CHIEF)).toBeNull();
  await look();
  await look();
  expect(heard()).toEqual([]);
  // One workflow can run for a push and for the pull request. Both count.
  home.shows = pull([run('lint', 'SUCCESS', '2'), run('lint', null, '1', 'pull_request')]);
  await look();
  await look();
  expect(heard()).toEqual([]);
  home.shows = pull([run('lint', 'SUCCESS')], { mergeable: 'CONFLICTING' });
  await look();
  expect(heard()).toEqual([
    `chief: ${URL}: It cannot merge. It has conflicts with its target branch ${AT}`,
  ]);
});

test('an agent hears it when no result comes, and a limit of GitHub stops the questions', async () => {
  const { db, home, wait, look, heard } = start();
  const ticket = create_ticket(db);
  home.shows = pull([run('server', null, null)]);
  await wait(CHIEF);
  await wait({ kind: 'ticket', id: ticket.id });
  const reset = home.now + 600;
  home.shows = {
    status: 403,
    headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset) },
  };
  const before = home.questions;
  await look();
  await look();
  expect(home.questions - before).toBe(1);
  home.now = reset;
  home.shows = pull([run('server', null, null)]);
  // Nobody hears for a finished Ticket.
  db.write((tx) => tx.run("UPDATE tickets SET stage='done' WHERE id=?", [ticket.id]));
  await look();
  expect(home.questions - before).toBe(2);
  expect(heard()).toEqual([]);
  home.now += 2 * 60 * 60;
  await look();
  expect(heard()).toEqual([
    `chief: ${URL}: The checks have no result after 2 hours. Not finished: “server”, “web”. To wait again, run \`panels wait-for-checks\` again.`,
  ]);
  // The User disconnects GitHub.
  await wait(CHIEF);
  db.write((tx) => tx.run("UPDATE connection_accounts SET state='signed_out'"));
  await look();
  expect(heard()[0]).toContain('GitHub is signed out.');
  expect(db.read((sql) => sql.all('SELECT * FROM check_waits'))).toEqual([]);
});
