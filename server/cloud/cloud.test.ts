import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChangeSignal } from '../core/changes/index.ts';
import type { Database } from '../core/database/contracts.ts';
import { initialize_server_location } from '../server_link/data.ts';
import { SqliteCommandMailbox } from '../executor/home_mailbox.ts';
import { MachinePresenceService } from '../executor/home_presence.ts';
import { machine_lease_request } from '../machines/fixture.ts';
import { MachineRemovals } from '../machines/removal.ts';
import type { HomeSignInView } from '../agent_sign_ins/contracts.ts';
import { create, fixture } from '../tests/ticket_fixture.ts';
import { read_ticket } from '../tickets/data/index.ts';
import type { EmptyBox } from './contracts.ts';
import { BoxRefusal } from './host/contracts.ts';
import type { BoxSeller } from './host/contracts.ts';
import { bind_branch_reader } from '../github/branches.ts';
import { read_ticket_workspace_repository } from '../ticket_workspaces/repository.ts';
import { replace_cloud_computer } from '../work_moves/removed_machine.ts';
import { create_operation } from '../work_moves/operations.ts';
import { OWNER } from '../core/contracts.ts';
import { copies_of } from '../connections/copies.ts';
import { bind_cloud_computers } from './bound.ts';
import { CLOUD_ACCOUNT, read_cloud_computer } from './data.ts';
import { CloudComputers } from './index.ts';
import { RELEASE_REPOSITORY } from '../environments/release/source.ts';
import { GitHubReleaseServerPackages } from '../server_move/packages/github_releases.ts';
import { MachinePackages } from './setup/package.ts';
import { turn_cloud } from './switch.ts';

const DONE =
  "stage='done',stage_reviewers='{}',ceiling='done',ceiling_holder=json_object('kind','owner','id','owner'),pending_proposal=NULL";
beforeEach(() => vi.useFakeTimers());
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
});
/** One Ticket on a cloud computer. The seller and the machine code are false, and all else is real. */
function home(
  signed_in: { agent: HomeSignInView['state']; at_ms: number } = { agent: 'signed_in', at_ms: 0 },
) {
  const continue_work = vi.fn(async (..._work: unknown[]) => {});
  const changes = new ChangeSignal();
  const database: Database = fixture({ onChange: () => changes.emit() });
  initialize_server_location(database);
  const boxes = new Set<string>();
  const calls: string[] = [];
  const refuse: { make?: BoxRefusal; connect?: BoxRefusal; remove?: BoxRefusal } = {};
  const seller: BoxSeller = {
    stay_awake_command: ['true'],
    async make(name) {
      calls.push('make');
      if (refuse.make) throw refuse.make;
      boxes.add(name);
    },
    async remove(name) {
      calls.push('remove');
      if (refuse.remove) throw refuse.remove;
      boxes.delete(name);
    },
    async connect() {
      calls.push('connect');
      if (refuse.connect) throw refuse.connect;
      return { stream: new PassThrough(), ends_at: Date.now() / 1000 + 3600 };
    },
    list: async () => [...boxes],
    run: async () => ({ exit_code: 0, stdout: '', stderr: '' }),
    write: async () => {},
    start_link: async () => {},
  };
  const machines = new Map<string, MachinePresenceService>();
  const presence = (machine_id: string) => {
    let kept = machines.get(machine_id);
    if (!kept) {
      const mailbox = new SqliteCommandMailbox(database, { machine_id });
      kept = new MachinePresenceService(database, mailbox, { changes, machine_id });
      machines.set(machine_id, kept);
    }
    return kept;
  };
  const lease = (machine_id: string, can_sleep: boolean, protocol_version?: number) => {
    const request = machine_lease_request();
    if (protocol_version !== undefined) request.identity.protocol_version = protocol_version;
    return presence(machine_id).accept_lease({
      ...request,
      removes_itself: true,
      can_sleep,
    });
  };
  const open = { links: 0 };
  const kept = { count: 0, items: [] as never[], meanwhile: [] as (() => void)[] };
  const command = (operation: string, machine_id: string, conversation_id: string | null) =>
    database.write((tx) =>
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,conversation_id,command_json,state,created_at_ms,machine_id) VALUES(?,'i',?,?,'{}','finished',0,?)",
        [randomUUID(), operation, conversation_id, machine_id],
      ),
    );
  const joins = async (box: EmptyBox) => {
    await box.open_link();
    await lease(box.machine_id, false);
  };
  const set_up = vi.fn(joins);
  const get_machine_code = vi.fn(async () => {});
  const cloud = new CloudComputers({
    database,
    changes,
    writes_open: () => true,
    seller: () => seller,
    accept_link(stream) {
      open.links++;
      const closed = Promise.withResolvers<void>();
      void closed.promise.then(() => open.links--);
      stream.once('close', () => closed.resolve());
      return { closed: closed.promise, close: () => void stream.destroy() };
    },
    presence: async (machine_id) => presence(machine_id),
    removals: new MachineRemovals({
      database,
      system: { leave_removed_machine: async () => {} } as never,
      registry: {
        get: () => null,
        server_moves: () => false,
        kept_work: async (machine_id: string) => {
          command('read_model_list', machine_id, null);
          for (const come of kept.meanwhile.splice(0)) come();
          return kept;
        },
      } as never,
      now: () => Date.now() / 1000,
    }),
    sign_ins: {
      use_on: () => {},
      offers: async () => [],
      state: () => signed_in.agent,
      signed_in_at_ms: () => signed_in.at_ms,
    },
    continue_work,
    start_moved: () => {},
    replace: (ticket_id) =>
      replace_cloud_computer(database, { leave_removed_machine: async () => {} }, ticket_id, 1),
    prepare_set_up: async () => {
      await get_machine_code();
      return set_up;
    },
  });
  bind_cloud_computers(database, cloud);
  const connect = (service: string) =>
    database.write((tx) =>
      tx.run(
        "INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at) VALUES(?,?,?,?,'sign_in','none','active',0,0)",
        [`account_${service}`, service, service, service],
      ),
    );
  connect(CLOUD_ACCOUNT);
  const ticket = create(database);
  database.write((tx) => turn_cloud(tx, false));
  expect(() => database.write((tx) => cloud.reserve(tx))).toThrow('are off');
  // A home where nobody used the switch has the cloud on.
  database.write((tx) => tx.run('DELETE FROM cloud_switch'));
  const machine_id = database.write((tx) => {
    tx.run(
      "INSERT INTO ticket_repositories(ticket_id,name,repository_url,created_at) VALUES(?,'shop','https://github.com/example/shop',0)",
      [ticket.id],
    );
    const id = cloud.reserve(tx);
    tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [id, ticket.id]);
    return id;
  });
  cloud.start();
  expect(database.read((sql) => cloud.view(sql, machine_id))?.state).toBe('waits_for_setup');
  connect('github');
  const leave_account = () =>
    database.write((tx) =>
      tx.run('DELETE FROM connection_accounts WHERE service=?', [CLOUD_ACCOUNT]),
    );
  cleanups.push(() => cloud.stop());
  const edit = (sql: string) =>
    database.write((tx) => tx.run(`UPDATE tickets SET ${sql} WHERE id=?`, [ticket.id]));
  const view = () => database.read((sql) => cloud.view(sql, machine_id));
  const until = async (check: () => void) => {
    for (let looks = 0; looks < 300; looks++) {
      await vi.advanceTimersByTimeAsync(200);
      try {
        return check();
      } catch {
        // Not yet.
      }
    }
    check();
  };
  return {
    cloud,
    database,
    leave_account,
    connect_account: () => connect(CLOUD_ACCOUNT),
    signed_in,
    continue_work,
    ticket,
    machine_id,
    boxes,
    calls,
    refuse,
    open,
    kept,
    command,
    set_up,
    get_machine_code,
    joins,
    lease,
    edit,
    view,
    until,
  };
}

test('a box is made for work, sleeps after it, wakes for the next work, and goes with its Ticket', async () => {
  const at = home();
  expect(at.view()?.state).toBe('starting');
  await at.until(() => expect(at.view()?.state).toBe('working'));
  expect(at.boxes.size).toBe(1);

  at.edit('is_backlogged=1');
  await vi.advanceTimersByTimeAsync(20_000);
  expect(at.open.links).toBe(1);
  // The process of the agent holds its timer, so the timer cannot fire while the box sleeps.
  at.database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('timer','claude','/synthetic','full',0)",
    );
    tx.run("INSERT INTO conversation_native_timer_slots VALUES('timer',?,0)", [at.machine_id]);
  });
  await at.lease(at.machine_id, true);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(at.open.links).toBe(1);
  at.database.write((tx) => tx.run('DELETE FROM conversation_native_timer_slots'));
  await at.lease(at.machine_id, true);
  await at.until(() => expect(at.view()?.state).toBe('asleep'));
  expect(at.open.links).toBe(0);

  at.database.write((tx) => turn_cloud(tx, false));
  at.edit('is_backlogged=0');
  await vi.advanceTimersByTimeAsync(20_000);
  expect([at.boxes.size, at.open.links]).toEqual([1, 0]);
  at.database.write((tx) => turn_cloud(tx, true));
  await at.until(() => expect(at.open.links).toBe(1));
  expect(at.view()?.state).toBe('waking');
  await at.lease(at.machine_id, true);
  expect(at.view()?.state).toBe('working');

  const open = at.database.read((sql) =>
    sql.get<Record<string, string | null>>(
      'SELECT stage,stage_reviewers,ceiling,ceiling_holder,pending_proposal FROM tickets WHERE id=?',
      [at.ticket.id],
    ),
  )!;
  at.database.write((tx) => turn_cloud(tx, false));
  at.edit(DONE);
  // The logins on its disk count as there until the seller deleted the box.
  at.database.write((tx) =>
    tx.run("INSERT INTO connection_copies VALUES(?,'notes','Notes','Studio',1)", [at.machine_id]),
  );
  const copies = () => at.database.read((sql) => copies_of(sql, at.machine_id)).length;
  at.refuse.remove = new BoxRefusal('other', 'not now');
  await vi.advanceTimersByTimeAsync(20_000);
  expect([at.boxes.size, copies()]).toEqual([1, 1]);
  delete at.refuse.remove;
  await at.until(() => expect(at.view()).toBeNull());
  expect([at.boxes.size, at.open.links, copies()]).toEqual([0, 0, 0]);

  const pushed = `ticket/${at.ticket.id}-work`;
  at.database.write((tx) =>
    tx.run(
      "INSERT INTO project_repositories(id,project_id,name,repository_url,default_branch,ticket_use,created_at) VALUES('main','project_other','main','https://github.com/example/main','main','main',0)",
    ),
  );
  at.edit("project_id='project_other'");
  bind_branch_reader(at.database, {
    branch_heads: async () => new Map([[pushed, 'a'.repeat(40)]]),
  });
  at.edit(
    Object.entries(open)
      .map(([name, value]) => `${name}=${value === null ? 'NULL' : `'${value}'`}`)
      .join(','),
  );
  await vi.advanceTimersByTimeAsync(20_000);
  expect(at.boxes.size).toBe(0);
  at.database.write((tx) => turn_cloud(tx, true));
  await at.until(() => expect(at.boxes.size).toBe(1));
  const { machine_id } = at.database.read((sql) => read_ticket(sql, at.ticket.id));
  expect(machine_id).not.toBe(at.machine_id);
  expect(
    at.database.read((sql) => read_ticket_workspace_repository(sql, at.ticket.id)).published_branch,
  ).toBe(pushed);
  await check_kept_work();
  await check_new_sign_in();
}, 30_000);

/** The agent goes on one time after a new sign-in, and a turn that failed so keeps no box awake. */
async function check_new_sign_in() {
  const at = home();
  await at.until(() => expect(at.view()?.state).toBe('working'));
  let sequence = 0;
  const record = (kind: string, payload: object) =>
    at.database.write((tx) =>
      tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,?)', [
        'work',
        ++sequence,
        kind,
        JSON.stringify(payload),
        Math.floor(Date.now() / 1000),
      ]),
    );
  at.database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at,machine_id) VALUES('work','claude','fixture','/synthetic','full',0,?)",
      [at.machine_id],
    );
    tx.run("UPDATE tickets SET conversation_id='work' WHERE id=?", [at.ticket.id]);
    tx.run("UPDATE ticket_step_attempts SET state='waiting' WHERE ticket_id=?", [at.ticket.id]);
  });
  const fail = async () => {
    record('turn_ended', { ending: 'failed', sign_in_needed: true });
    await at.until(() => expect(at.view()?.problem?.kind).toBe('sign_in'));
    await vi.advanceTimersByTimeAsync(10_000);
  };
  const sign_in = async () => {
    at.signed_in.at_ms = Date.now();
    await vi.advanceTimersByTimeAsync(10_000);
  };
  await fail();
  await at.lease(at.machine_id, true);
  await at.until(() => expect(at.open.links).toBe(0));
  expect(at.continue_work).not.toHaveBeenCalled();
  await sign_in();
  expect(at.view()?.problem).toBeNull();
  expect(at.continue_work.mock.calls).toEqual([
    [{ kind: 'ticket', id: at.ticket.id }, 'work', 'sign_in:work:1'],
  ]);
  record('prompt', {});
  await fail();
  record('prompt', {});
  await sign_in();
  expect(at.continue_work).toHaveBeenCalledOnce();
  expect(at.view()?.problem).toBeNull();
}

/** Work that only the box has keeps the box until a person looks. */
async function check_kept_work() {
  const at = home();
  await at.until(() => expect(at.view()?.state).toBe('working'));
  at.kept.count = 1;
  at.edit(DONE);
  await at.lease(at.machine_id, true);
  await at.until(() =>
    expect(at.view()?.problem).toEqual({ kind: 'work_not_pushed', kept: [], count: 1 }),
  );
  await at.until(() => expect(at.open.links).toBe(0));
  expect(at.boxes.size).toBe(1);
  const seen = { kept: [], count: 1 };
  at.kept.count = 2;
  // A deletion also wakes the box while the switch is off.
  at.database.write((tx) => turn_cloud(tx, false));
  const refused = expect(at.cloud.delete_with_work(at.machine_id, seen)).rejects.toMatchObject({
    code: 'revision_conflict',
    detail: { count: 2 },
  });
  await at.until(() => expect(at.open.links).toBe(1));
  await at.lease(at.machine_id, true);
  await vi.advanceTimersByTimeAsync(1_000);
  await refused;
  at.database.write((tx) => turn_cloud(tx, true));
  expect(at.boxes.size).toBe(1);
  await vi.advanceTimersByTimeAsync(80_000);
  await at.lease(at.machine_id, true);
  await at.until(() => expect(at.open.links).toBe(0));
  at.kept.count = 0;
  // A message comes while the box looks for its work. The box stays, also after the turn of the message.
  at.kept.meanwhile.push(() =>
    at.database.write((tx) =>
      tx.run(
        "INSERT INTO messages(message_id,recipient_kind,recipient_id,target,state,queue_order,attempt_id,payload) VALUES('late','ticket',?,'{}','waiting',1,'a','{}')",
        [at.ticket.id],
      ),
    ),
  );
  at.cloud.try_again(at.machine_id);
  await at.until(() => expect(at.open.links).toBe(1));
  await at.lease(at.machine_id, true);
  await vi.advanceTimersByTimeAsync(20_000);
  expect([at.kept.meanwhile.length, at.boxes.size, at.open.links]).toEqual([0, 1, 1]);
  let commands = 0;
  const come = () => {
    at.command('write_prompt', at.machine_id, 'late');
    if (++commands < 5) at.kept.meanwhile.push(come);
  };
  at.kept.meanwhile.push(come);
  at.database.write((tx) => tx.run("DELETE FROM messages WHERE message_id='late'"));
  await at.lease(at.machine_id, true);
  await at.until(() => expect(at.boxes.size).toBe(0));
  expect(commands).toBe(5);
}

test('three failed tries stop with the reason, a refusal of the seller is no failed try, and only its word makes a box lost', async () => {
  const at = home({ agent: 'none', at_ms: 0 });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(at.view()).toMatchObject({ state: 'waits_for_setup', problem: null });
  at.signed_in.agent = 'ended';
  await at.until(() =>
    expect(at.view()?.problem).toEqual({ kind: 'sign_in', account: at.ticket.employee_backend }),
  );
  at.edit("employee_backend='claude',employee_account_id='acc_studio'");
  await at.until(() =>
    expect(at.view()?.problem).toEqual({ kind: 'sign_in', account: 'acc_studio' }),
  );
  at.edit(
    `employee_backend='${at.ticket.employee_backend}',employee_account_id='${at.ticket.employee_account_id}'`,
  );
  const move = () =>
    create_operation({ database: at.database, principal: OWNER } as never, 'cloud', {
      kind: 'ticket',
      id: at.ticket.id,
    });
  expect(move).toThrow('not set up yet');
  expect(await at.cloud.destination()).toMatchObject({ machine_id: 'cloud', ready: false });
  at.signed_in.agent = 'signed_in';
  at.refuse.make = new BoxRefusal('plan_full', 'full');
  await at.until(() => expect(at.view()?.state).toBe('waits_for_computer'));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(at.view()?.state).toBe('waits_for_computer');
  delete at.refuse.make;
  // GitHub does not give the machine code. No box is made for that, and the person hears it after an hour.
  const makes = () => at.calls.filter((call) => call === 'make').length;
  at.get_machine_code.mockRejectedValue(new BoxRefusal('busy', 'Not from GitHub.'));
  at.cloud.try_again(at.machine_id);
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  const before = makes();
  await vi.advanceTimersByTimeAsync(40 * 60_000);
  expect(at.view()?.problem).toBeNull();
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(at.view()?.problem).toEqual({ kind: 'setup_failed', reason: 'Not from GitHub.' });
  expect(makes()).toBe(before);
  at.get_machine_code.mockResolvedValue(undefined);
  at.set_up.mockRejectedValue(new Error('No disk.'));
  at.cloud.try_again(at.machine_id);
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(at.view()?.problem).toEqual({ kind: 'setup_failed', reason: 'No disk.' });
  expect([at.set_up.mock.calls.length, at.boxes.size]).toEqual([3, 0]);
  at.set_up.mockImplementation(at.joins);
  // It joins, and then the last command of the setup loses its connection. The box stays.
  for (let tries = 0; tries < 2; tries++) at.set_up.mockRejectedValueOnce(new Error('No disk.'));
  at.set_up.mockImplementationOnce(async (box) => {
    await at.joins(box);
    throw new Error('cut');
  });
  at.database.write((tx) => {
    tx.run("UPDATE connection_accounts SET state='signed_out' WHERE service=?", [CLOUD_ACCOUNT]);
    tx.run(
      "INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at) SELECT 'later',service,service_name,connector_service,auth_type,permission,'active',1,1 FROM connection_accounts WHERE service=?",
      [CLOUD_ACCOUNT],
    );
  });
  at.cloud.try_again(at.machine_id);
  await at.until(() => expect(at.set_up).toHaveBeenCalledTimes(6));
  await at.until(() => expect(at.open.links).toBe(1));
  await at.lease(at.machine_id, false);
  await at.until(() => expect(at.view()).toMatchObject({ state: 'working', problem: null }));
  expect([at.set_up.mock.calls.length, at.boxes.size]).toEqual([6, 1]);
  expect(at.database.read((sql) => read_cloud_computer(sql, at.machine_id))?.account_id).toBe(
    'later',
  );
  await check_silent_box();
  await check_cut_link();
  vi.useRealTimers();
  await check_download();
}, 30_000);

/** Only an answer that can change by itself is no failed try. */
async function check_download() {
  const root = await mkdtemp(join(tmpdir(), 'cloud-package-'));
  const failure = (answer: () => Response) =>
    new MachinePackages(
      root,
      'a'.repeat(40),
      new GitHubReleaseServerPackages(RELEASE_REPOSITORY, null, async () => answer()),
    )
      .get(new AbortController().signal)
      .catch((error: unknown) => (error instanceof BoxRefusal ? error.kind : 'failed_try'));
  const status = (code: number, headers = {}) => new Response(null, { status: code, headers });
  try {
    const cut = () => {
      throw new TypeError('fetch failed');
    };
    const half = () => new Response(new ReadableStream({ start: (body) => body.error('cut') }));
    const limit = () => status(403, { 'x-ratelimit-remaining': '0' });
    for (const answer of [cut, half, limit, () => status(429), () => status(503)])
      expect(await failure(answer)).toBe('busy');
    for (const answer of [401, 403, 404])
      expect(await failure(() => status(answer))).toBe('failed_try');
  } finally {
    await rm(root, { recursive: true });
  }
}

/** Three links without an answer stop with the reason, also after Done, and the box stays. */
async function check_silent_box() {
  const at = home();
  await at.until(() => expect(at.view()?.state).toBe('working'));
  at.edit(DONE);
  const stopped = { kind: 'setup_failed', reason: expect.stringContaining('did not answer') };
  await vi.advanceTimersByTimeAsync(9 * 60_000);
  expect(at.view()?.problem).toBeNull();
  await vi.advanceTimersByTimeAsync(9 * 60_000);
  expect(at.view()?.problem).toEqual(stopped);
  expect([at.boxes.size, at.open.links]).toEqual([1, 0]);
  // The home refuses its machine code, and no update repairs that.
  at.cloud.try_again(at.machine_id);
  for (let minutes = 0; minutes < 50; minutes++) {
    if (at.open.links) await at.lease(at.machine_id, true, 1);
    await vi.advanceTimersByTimeAsync(60_000);
  }
  expect(at.view()?.problem).toEqual({
    kind: 'setup_failed',
    reason: expect.stringContaining('update did not work'),
  });
  expect([at.boxes.size, at.open.links]).toEqual([1, 0]);
  // A person deletes it, so the home asks the box one more time.
  at.kept.count = 1;
  const seen = { kept: [], count: 1 };
  const deleted = at.cloud.delete_with_work(at.machine_id, seen);
  await at.until(() => expect(at.open.links).toBe(1));
  await at.lease(at.machine_id, true);
  await vi.advanceTimersByTimeAsync(1_000);
  await deleted;
  await at.until(() => expect(at.boxes.size).toBe(0));
}

/** A cut link opens again and asks. */
async function check_cut_link() {
  const at = home();
  await at.until(() => expect(at.view()?.state).toBe('working'));
  at.edit('is_backlogged=1');
  at.refuse.connect = new BoxRefusal('other', 'not now');
  // The key of the link ends after an hour, and the machine is not marked as asleep.
  await vi.advanceTimersByTimeAsync(70 * 60_000);
  expect(at.view()?.state).toBe('waking');
  delete at.refuse.connect;
  await vi.advanceTimersByTimeAsync(11 * 60_000);
  await at.lease(at.machine_id, true);
  await at.until(() => expect(at.view()?.state).toBe('asleep'));

  at.leave_account();
  await at.until(() => expect(at.view()?.problem).toEqual({ kind: 'lost' }));
  at.connect_account();
  at.cloud.try_again(at.machine_id);
  expect(at.view()?.state).toBe('asleep');

  at.refuse.connect = new BoxRefusal('gone', 'gone');
  await expect(at.cloud.awake(at.machine_id)).rejects.toThrow('cannot start now');
  expect(at.view()?.problem).toEqual({ kind: 'lost' });
  const made = at.calls.filter((call) => call === 'make').length;
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(at.calls.filter((call) => call === 'make').length).toBe(made);

  // Without the account, nobody can delete the box, and its finished Ticket lets it go.
  at.leave_account();
  at.edit(DONE);
  await at.until(() => expect(at.view()).toBeNull());
  expect(at.calls.at(-1)).not.toBe('remove');
}
