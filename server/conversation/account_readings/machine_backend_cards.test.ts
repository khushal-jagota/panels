import {
  a_broken_wire_value_is_refused_with_its_reason,
  the_wire_schema_is_valid,
} from '../../executor/testing/wire_schema.ts';
import type { Database } from '../../core/database/contracts.ts';
import { mark } from '../../agent_sign_ins/data.ts';
import { add_account } from '../../agent_accounts/index.ts';
import { seed_machine_lease } from '../../machines/fixture.ts';
import { MachinePresenceService } from '../../executor/home_presence.ts';
import { ChangeSignal } from '../../core/changes/index.ts';
import { BackendSnapshotService } from '../snapshot/service.ts';
import { RecordingBackendProbeEnvironment } from '../snapshot/recording_environment.ts';
import { decode_value } from '../../executor/protocol.ts';
import type { BackendRequest } from '../../executor/wire.generated.ts';
import { decode_machine_update } from '../snapshot/machine.ts';
/** Distinct gap: Home-only card tests cannot prove provider state stays with its machine. */
import { expect, test, vi } from 'vitest';
import { create, fixture, fixture_path } from '../../tests/ticket_fixture.ts';
import { createApp } from '../../app.ts';
import { loadConfig } from '../../core/config.ts';
import { BackendPickerResources, backend_resource_key } from '../snapshot/resource_versions.ts';
import { createRoutes as createResourceRoutes } from '../../resource_versions/routes.ts';
import { bind_cloud_computers } from '../../cloud/bound.ts';
import { CARD_REREAD_AFTER_MS, HomeCatalogRelay } from '../../executor/catalog_relay.ts';
import {
  BackendStateStore,
  keep_backend_card_failure,
  save_machine_model_list,
} from '../backend_state.ts';
import { createBackendRoutes, refresh_backend_usage } from '../snapshot/routes.ts';
import { create_backend_runtime } from '../snapshot/composition.ts';
import { ConversationHttpWriteScope } from '../http/writes.ts';
import type { BackendHttpRuntime, BackendSnapshot } from '../snapshot/contracts.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';
import { run_backend_request } from '../../executor/backend_controls.ts';
import { decode_machine_usage } from '../backend_usage/machine.ts';
import type { BackendUsageAdapter } from '../backend_usage/contracts.ts';
import { usage_window } from '../backend_usage/logic/windows.ts';
import { built_in_driver_of } from '../../drivers/built_in_manifests.ts';
import { launch_headers } from '../../testing/launch_identity.ts';
import { HomeBackendControlRelay } from '../../executor/backend_control_relay.ts';
import { Deferred } from '../../core/deferred.ts';
import { add_first_accounts } from '../../agent_accounts/index.ts';
import { account_list_text } from '../../agent_accounts/cli/list_text.ts';
import { refresh_route } from '../../agent_accounts/routes.ts';
import type { AccountList } from '../../agent_accounts/contracts.ts';
import type { UsageHttpRuntime } from '../usage/contracts.ts';
import { createUsageRoutes } from '../usage/routes.ts';
import { RecordedUsageWindows } from '../usage/recorded_windows.ts';
import { RecordedUsageResources } from '../usage/resource_versions.ts';
import { AntigravityUsageAdapter } from '../../drivers/antigravity/runtime/allowance_usage.ts';
import { CodexUsageAdapter } from '../../drivers/codex/runtime/allowance_usage.ts';
import { ClaudeUsageAdapter } from '../../drivers/claude/runtime/allowance_usage.ts';
const key = parse_backend_instance_id('codex');
const snapshot: BackendSnapshot = {
  backend_key: key,
  installed: true,
  executable_path: '/machine/codex',
  version: '1',
  identity: {
    status: 'authenticated',
    account_label: 'Machine account',
    detail: null,
    login_command: null,
  },
  available_models: [
    {
      model_id: 'native',
      display_name: null,
      detail: null,
      reasoning_effort_options: null,
      selected_variant: null,
      version: [],
      resolved_model_id: null,
    },
  ],
  reasoning_effort_options: [],
  default_model_id: null,
  default_reasoning_effort: null,
  update_advisory: null,
  diagnoses: [],
  models_complete: true,
};
const no_account = { account_label: null, account_detail: null };
const usage = (percent: number) => ({
  backend_key: key,
  outcome: 'succeeded' as const,
  detail: null,
  observed_at: new Date('2026-11-22T10:00:00Z'),
  windows: [
    usage_window({
      id: 'five_hour',
      kind: 'five_hour',
      model_scope: null,
      used_percent: percent,
      resets_at: new Date('2026-11-22T15:00:00Z'),
    }),
  ],
});

test.each([HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID])(
  'machine %s cards and sign-in never borrow the server allowance or provider controller',
  async (machine_id) => {
    const database = fixture();
    database.write((tx) => {
      seed_machine_lease(tx, machine_id);
      save_machine_model_list(tx, machine_id, snapshot, snapshot.backend_key);
      // Legal older wire snapshots omit optional model fields. Versioned reads must
      // normalize them exactly as the ordinary catalog relay does.
      tx.run(
        'UPDATE machine_backend_snapshots SET snapshot_json=? WHERE machine_id=? AND backend_key=?',
        [
          JSON.stringify({ ...snapshot, available_models: [{ model_id: 'native' }] }),
          machine_id,
          key,
        ],
      );
    });
    const write = vi.fn();
    const backend_database: Database = {
      read: database.read,
      close: database.close,
      write(work, options) {
        write();
        return database.write(work, options);
      },
    };
    const state = new BackendStateStore(backend_database);
    state.keep_successful_usage(usage(91), undefined, no_account, key);
    state.keep_successful_usage(usage(17), machine_id, no_account, key);
    const home_sign_in = vi.fn(() => null);
    const operations: string[] = [];
    const accounts: (string | undefined)[] = [];
    let available = true;
    let installs = true;
    const install_id = '0b9b14f6-3fe8-4bcc-a23b-e57af4c4b410';
    let install_failure: string | undefined;
    let sign_in_state = 'pending';
    let queued = false;
    const queue_entry = {
      outcome: 'queued',
      update_id: 'sample',
      workers: 2,
      detail: 'Update waiting for 2 tasks',
      output_tail: '',
    };
    const catalog_snapshot = vi.fn(async (_key: unknown, _options: unknown) => snapshot);
    const backend_ids = [key];
    const runtime: BackendHttpRuntime = {
      database: backend_database,
      backend_state: state,
      backend_ids,
      drivers: [],
      driver_of: (name) => built_in_driver_of(name) ?? null,
      reports_allowance_usage: () => false,
      backend_snapshots: {
        retained: () => snapshot,
        snapshot: async () => snapshot,
        snapshots: async () => [snapshot],
        update_backend: vi.fn(),
      },
      backend_usage: { refresh: vi.fn() },
      sign_in: home_sign_in,
      settled: async () => {},
      machine_catalog: () => ({
        retained: () => snapshot,
        snapshot: catalog_snapshot,
        identity: null,
        ready: true,
        owns_conversation: () => false,
      }),
      machine_backends: (selected) => {
        expect(selected).toBe(machine_id);
        return {
          get available() {
            return available;
          },
          get installs() {
            return installs;
          },
          async request(request) {
            operations.push(request.operation);
            accounts.push(request.account_id);
            if (!available) throw new Error('machine absent');
            if (request.operation === 'capabilities')
              return {
                can_sign_in: true,
                reports_allowance_usage: true,
                ...(queued ? { update: queue_entry } : {}),
                install_failure,
              };
            if (request.operation === 'update_backend') {
              expect(request.allow_queue).toBe(true);
              queued = true;
              return queue_entry;
            }
            if (request.operation === 'install_backend') {
              // Only the agent crosses to the machine.
              expect(request).toEqual({
                backend_key: key,
                operation: 'install_backend',
                update_id: install_id,
              });
              return { outcome: 'succeeded', detail: 'Installed 2.0.0.', output_tail: '' };
            }
            if (request.operation === 'cancel_update') {
              expect(request.update_id).toBe('sample');
              queued = false;
              return { outcome: 'cancelled', detail: 'Cancelled', output_tail: '' };
            }
            if (request.operation === 'refresh_usage') return JSON.parse(JSON.stringify(usage(23)));
            if (request.operation === 'sign_in_read') return { sign_in: { state: sign_in_state } };
            return { sign_in: null };
          },
        };
      },
    };
    const writes = new ConversationHttpWriteScope();
    const app = await createApp(
      loadConfig(undefined, {
        REGULAR_STAFF_TEST_MODE: '1',
        REGULAR_STAFF_DB_PATH: fixture_path(database),
      }),
      {
        database,
        areas: [
          { prefix: '/api', routes: createResourceRoutes([new BackendPickerResources(runtime)]) },
          {
            prefix: '/api/conversation',
            routes: createBackendRoutes(runtime, { available: true, writes }),
          },
        ],
      },
    );
    try {
      const path = `/api/conversation/backends?machine_id=${machine_id}`;
      const card = (await app.inject({ method: 'GET', url: path })).json().backends[0];
      expect(card.used_in_conversation).toBe(false);
      expect(card.cached_usage.windows[0].used_percent).toBe(17);
      expect([card.can_sign_in, card.reports_allowance_usage]).toEqual([true, true]);
      // Gap: ordinary card checks did not prove a warm read is command/write free, or
      // that the versioned envelope shares its saved body and epoch with revision probes.
      operations.length = 0;
      write.mockClear();
      const versioned = (await app.inject({ method: 'GET', url: path + '&versioned=true' })).json();
      expect(versioned.body.backends[0]).toEqual(card);
      const resource_key = backend_resource_key({ machine_id }, HOME_MACHINE_ID);
      const probe = (
        await app.inject({
          method: 'GET',
          url: '/api/resource-versions?keys=' + encodeURIComponent(JSON.stringify([resource_key])),
        })
      ).json();
      expect(probe.epoch).toBe(versioned.epoch);
      expect(probe.resources).toEqual([{ key: resource_key, revision: versioned.revision }]);
      database.write((tx) =>
        tx.run('UPDATE machines SET name=? WHERE machine_id=?', ['Renamed', machine_id]),
      );
      const unchanged = (
        await app.inject({
          method: 'GET',
          url: '/api/resource-versions?keys=' + encodeURIComponent(JSON.stringify([resource_key])),
        })
      ).json();
      expect(unchanged.resources[0].revision).toBe(versioned.revision);
      if (machine_id === HOME_MACHINE_ID) {
        const ticket = create(database);
        const ticketPath = backend_resource_key({ ticket_id: ticket.id }, HOME_MACHINE_ID);
        const otherPath = backend_resource_key(
          { machine_id: ORIGINAL_MAC_MACHINE_ID },
          HOME_MACHINE_ID,
        );
        const read = async (url: string) => {
          if (url === otherPath)
            return (
              await app.inject({
                url: '/api/resource-versions?keys=' + encodeURIComponent(JSON.stringify([url])),
              })
            ).json().resources[0];
          return (
            await app.inject(
              url === ticketPath
                ? {
                    method: 'POST',
                    url: '/api/conversation/backends?versioned=true',
                    payload: { ticket_id: ticket.id },
                  }
                : { url: url + '&versioned=true' },
            )
          ).json();
        };
        database.write((tx) =>
          tx.run(
            "UPDATE machine_backend_snapshots SET snapshot_json=json_set(snapshot_json,'$.models_good_at',read_at) WHERE machine_id=? AND backend_key=?",
            [machine_id, key],
          ),
        );
        const before = await Promise.all([path, ticketPath, otherPath].map(read));
        // Build 36 needs identity status on both reads and the account label in Settings.
        for (const response of before.slice(0, 2)) {
          const agent = response.body.backends[0];
          expect(agent.identity).toEqual({
            status: 'authenticated',
            account_label: 'Machine account',
            detail: null,
          });
          expect(agent.readiness.login.state).toBe('signed_in');
        }
        const mark = (failed: boolean) =>
          database.write((tx) =>
            tx.run(
              "UPDATE machine_backend_snapshots SET snapshot_json=json_set(snapshot_json,'$.models_failed',json(?)) WHERE machine_id=? AND backend_key=?",
              [JSON.stringify(failed), machine_id, key],
            ),
          );
        mark(true);
        const after = await Promise.all([path, ticketPath, otherPath].map(read));
        for (const index of [0, 1]) {
          expect(before[index].revision).toBeTruthy();
          expect(after[index].revision).not.toBe(before[index].revision);
          expect(after[index].key).toBe(index ? ticketPath : resource_key);
          expect(after[index].epoch).toBe(before[index].epoch);
          const { readiness, ...rest } = after[index].body.backends[0];
          expect(readiness.models.reason).toBeTruthy();
          expect(readiness.models.stale).toBe(true);
          expect(readiness.models.last_good_at).toBe(
            before[index].body.backends[0].readiness.models.last_good_at,
          );
          expect({ ...rest, readiness: before[index].body.backends[0].readiness }).toEqual(
            before[index].body.backends[0],
          );
        }
        expect(after[2].revision).toBeTruthy();
        expect(after[2].revision).toBe(before[2].revision);
        mark(false);
      }
      write.mockClear();
      expect(operations).toEqual([]);
      expect(write).not.toHaveBeenCalled();
      await app.inject({ method: 'GET', url: path + '&refresh=true' });
      expect(operations).toEqual(['capabilities']);
      expect(write).not.toHaveBeenCalled();
      await app.inject({
        method: 'POST',
        url: `/api/conversation/backends/codex/sign-in?machine_id=${machine_id}`,
      });
      expect(operations).toContain('sign_in_start');
      const discovered = catalog_snapshot.mock.calls.length;
      const signin_path = `/api/conversation/backends/codex/sign-in?machine_id=${machine_id}`;
      await app.inject({ method: 'GET', url: signin_path });
      expect(catalog_snapshot.mock.calls.length).toBe(discovered);
      sign_in_state = 'confirmed';
      await app.inject({ method: 'GET', url: signin_path });
      expect(catalog_snapshot.mock.calls.length).toBe(discovered + 1);
      expect(catalog_snapshot.mock.calls.at(-1)?.[1]).toMatchObject({ refresh: true });
      // A stale switch must stop before an older machine gets the command or the card changes.
      const before = operations.length;
      for (const agent of ['mastracode']) {
        backend_ids.push(parse_backend_instance_id(agent));
        const result = await app.inject({
          method: 'DELETE',
          url: signin_path.replace('codex', agent),
        });
        expect(result.statusCode).toBe(404);
        backend_ids.pop();
      }
      expect(operations).toHaveLength(before);
      expect(catalog_snapshot).toHaveBeenCalledTimes(discovered + 1);
      expect(write).not.toHaveBeenCalled();
      expect((await app.inject({ method: 'DELETE', url: signin_path })).statusCode).toBe(200);
      expect(operations.slice(before)).toEqual(['sign_out']);
      expect(catalog_snapshot.mock.calls.at(-1)?.[1]).toMatchObject({ signed_out: true });
      expect(catalog_snapshot.mock.calls.length).toBe(discovered + 2);
      // Another account signs out alone. The machine's own login is never named.
      expect(new Set(accounts)).toEqual(new Set([undefined]));
      const work = database.write((tx) => {
        tx.run(
          "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.agent_accounts',json('true'))",
        );
        add_first_accounts(tx, 1);
        return add_account(tx, { program: key, name: 'Work', now: 1 });
      });
      const { account_id } = work;
      const choices = async () =>
        (await app.inject({ method: 'GET', url: path })).json().backends[0].accounts;
      expect(await choices()).toMatchObject([{ account_id: key }, { account_id, name: 'Work' }]);
      // An older cloud computer must show the saved account but refuse to start it.
      database.write((tx) => mark(tx, machine_id));
      expect(await choices()).toMatchObject([
        { account_id: key },
        {
          account_id,
          name: 'Work',
          readiness: { selectable: false, reason: expect.stringContaining('Update Regular Staff') },
        },
      ]);
      database.write((tx) =>
        tx.run(
          "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.cloud_accounts',json('true')) WHERE machine_id=?",
          [machine_id],
        ),
      );
      const current = await choices();
      expect(current).toMatchObject([{ account_id: key }, { account_id, name: 'Work' }]);
      expect(current[1].readiness.reason).not.toEqual(
        expect.stringContaining('Update Regular Staff'),
      );
      database.write((tx) => tx.run('DELETE FROM agent_sign_in_machines'));
      const work_path = `${signin_path}&account_id=${account_id}`;
      expect((await app.inject({ method: 'DELETE', url: work_path })).statusCode).toBe(200);
      expect([operations.at(-1), accounts.at(-1)]).toEqual(['sign_out', account_id]);
      expect(catalog_snapshot.mock.calls.at(-1)?.[1]).toMatchObject({
        signed_out: true,
        account_id,
      });
      expect(home_sign_in).not.toHaveBeenCalled();
      if (machine_id !== HOME_MACHINE_ID)
        expect(state.read_usage(key, HOME_MACHINE_ID, key)?.windows[0]?.used_percent).toBe(91);
      const update = '/api/conversation/backends/codex/update';
      const selection = '?machine_id=' + machine_id;
      const count = catalog_snapshot.mock.calls.length;
      expect((await app.inject({ method: 'POST', url: update + selection })).json()).toEqual(
        queue_entry,
      );
      expect(
        (await app.inject({ method: 'GET', url: update + '/sample' + selection })).json(),
      ).toEqual(queue_entry);
      expect(catalog_snapshot.mock.calls).toHaveLength(count);
      // A refresh reads each account. One that fails or stays silent costs the others nothing.
      const asked = () =>
        catalog_snapshot.mock.calls.map(
          ([, options]) => (options as { account_id: string }).account_id,
        );
      const silent = new Deferred<BackendSnapshot>();
      for (const added of [
        () => Promise.resolve(snapshot),
        () => Promise.reject(new Error('The added account did not answer')),
        () => silent.promise,
      ]) {
        catalog_snapshot.mockClear();
        catalog_snapshot.mockImplementation(async (_key, options) =>
          (options as { account_id: string }).account_id === account_id ? added() : snapshot,
        );
        const time = new AbortController();
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(time.signal);
        operations.length = 0;
        const answer = app.inject({ method: 'GET', url: path + '&refresh=true' });
        await vi.waitFor(() => expect(asked()).toEqual([key, account_id]));
        await vi.waitFor(() => expect(operations).toEqual(['capabilities']));
        await new Promise((resolve) => setImmediate(resolve));
        time.abort();
        const refreshed = await answer;
        timeout.mockRestore();
        expect(refreshed.statusCode).toBe(200);
        expect(refreshed.json().backends[0].pending_update).toEqual(queue_entry);
      }
      silent.resolve(snapshot);
      catalog_snapshot.mockImplementation(async () => snapshot);
      const cancel = { method: 'DELETE', url: update + '/sample' + selection } as const;
      expect((await app.inject(cancel)).json().outcome).toBe('cancelled');
      expect((await app.inject(cancel)).statusCode).toBe(409);
      expect(operations.filter((operation) => operation === 'cancel_update')).toHaveLength(1);
      // An install runs a vendor's code. Anything but an agent of the list, a machine and the User
      // is refused before the machine hears of it.
      const install = (agent: string, more = {}, query = '') =>
        app.inject({
          method: 'POST',
          url: `/api/conversation/backends/${agent}/install${selection}${query}`,
          payload: { install_id },
          ...more,
        });
      database.write((tx) => {
        tx.run(
          "INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES ('c_chief','codex','sample','/synthetic','full',1),('c_manager','codex','sample','/synthetic','full',1)",
        );
        tx.run(
          "INSERT INTO managers(id,title,manager_backend,manager_model,settled,sidebar_position,created_at,updated_at) VALUES('m','Garden','codex','sample-primary',0,0,1,1)",
        );
        tx.run(
          "INSERT OR REPLACE INTO agents(agent_key,conversation_id) VALUES('manager_chief','c_chief'),('manager_m','c_manager')",
        );
      });
      const saved = (await app.inject({ method: 'GET', url: path + '&versioned=true' })).json();
      expect(saved.body.backends[0].used_in_conversation).toBe(machine_id === HOME_MACHINE_ID);
      operations.length = 0;
      const refused = [
        await install('unknown'),
        await install('codex', { payload: {} }),
        await install('codex', { payload: { install_id: 'any text' } }),
        await install('codex', { payload: { install_id, version: '1.0.0' } }),
        await install('codex', {}, '&address=https%3A%2F%2Fexample.test'),
        await install('codex', { headers: launch_headers(database, 'c_manager') }),
      ];
      expect(refused.map(({ statusCode }) => statusCode)).toEqual([422, 422, 422, 422, 422, 400]);
      expect(refused.at(-1)!.json().error.code).toBe('agent_forbidden');
      expect(operations).toEqual([]);
      expect((await install('codex')).json().outcome).toBe('succeeded');
      expect(operations).toEqual(['install_backend']);
      expect(asked().slice(-2)).toEqual([key, account_id]);
      expect(card.can_install).toBeUndefined();
      // A machine without the agent: it can install it, says why the last try failed, or, with
      // older code, says what to do first.
      const missing = async () => {
        catalog_snapshot.mockResolvedValueOnce({ ...snapshot, installed: false });
        const answer = await app.inject({ method: 'GET', url: path + '&refresh=true' });
        const { can_install, install_note, install_failure: why } = answer.json().backends[0];
        return { can_install, install_note, why };
      };
      install_failure = 'The disk is full.';
      expect(await missing()).toEqual({ can_install: true, why: install_failure });
      installs = false;
      install_failure = undefined;
      expect(await missing()).toEqual({
        install_note: 'Update Regular Staff on this machine, then you can install it from here.',
        why: null,
      });
      available = false;
      const cached = (await app.inject({ method: 'GET', url: path })).json().backends[0];
      expect(cached.cached_usage.windows[0].used_percent).toBe(17);
    } finally {
      await app.close();
    }
  },
);

test('machine allowance outcomes stay distinct and an unsupported backend never shows a failure', async () => {
  expect(
    await run_backend_request({ backend_key: key, operation: 'capabilities' }, undefined),
  ).toEqual({ can_sign_in: false, reports_allowance_usage: false });
  // An absent source (no driver for the key on this machine) stays an error, not unsupported.
  expect(
    (await run_backend_request({ backend_key: key, operation: 'refresh_usage' }, undefined))
      .outcome,
  ).toBe('unavailable');
  // A known active backend with no reader confirms unsupported. The decision is the missing
  // reader, never the detail text.
  const without_reader = { status: {} as never };
  expect(
    await run_backend_request({ backend_key: key, operation: 'capabilities' }, without_reader),
  ).toEqual({ can_sign_in: false, reports_allowance_usage: false });
  expect(
    (await run_backend_request({ backend_key: key, operation: 'refresh_usage' }, without_reader))
      .outcome,
  ).toBe('unsupported');
  // The wire decoder accepts the new outcome, so a machine answer survives the boundary.
  expect(
    decode_machine_usage(key, {
      backend_key: key,
      outcome: 'unsupported',
      detail: 'This backend does not report allowance.',
      observed_at: null,
      windows: [],
    }).outcome,
  ).toBe('unsupported');
  // An account that nobody used has no reset time. Only a readable answer counts as "no figures".
  const claude_answers = (rate_limits: unknown) =>
    new ClaudeUsageAdapter({
      read_usage: async () => ({ rate_limits_available: true, rate_limits }),
      now: () => new Date(),
    }).refresh();
  const codex_answers = (primary: unknown) =>
    new CodexUsageAdapter({
      executable_path: () => '/fake/codex',
      read_codex_rate_limits: async () => JSON.stringify({ rateLimits: { primary } }),
      now: () => new Date(),
    }).refresh();
  const unused = { usedPercent: 0, windowDurationMins: 300 };
  for (const answer of [
    claude_answers({ five_hour: { utilization: 0, resets_at: null }, seven_day: null }),
    claude_answers({ limits: [{ group: 'session', percent: 0 }] }),
    codex_answers({ ...unused, resetsAt: null }),
    codex_answers(null),
  ])
    expect(await answer).toMatchObject({ outcome: 'succeeded', windows: [] });
  for (const answer of [
    claude_answers({}),
    claude_answers({ five_hour: { utilization: 0, resets_at: 'soon' } }),
    claude_answers({ five_hour: { resets_at: null } }),
    codex_answers({ ...unused, windowDurationMins: 1, resetsAt: 1_800_000_000 }),
    codex_answers('soon'),
  ])
    expect(await answer).toMatchObject({ outcome: 'failed' });
  const database = fixture();
  const state = new BackendStateStore(database);
  state.keep_successful_usage(usage(17), ORIGINAL_MAC_MACHINE_ID, no_account, key);
  const failure = decode_machine_usage(key, {
    backend_key: key,
    outcome: 'unauthenticated',
    detail: 'Sign in',
    observed_at: null,
    windows: [],
  });
  expect(failure.outcome).toBe('unauthenticated');
  expect(() =>
    state.keep_successful_usage(failure, ORIGINAL_MAC_MACHINE_ID, no_account, failure.backend_key),
  ).toThrow();
  expect(state.read_usage(key, ORIGINAL_MAC_MACHINE_ID, key)?.windows[0]?.used_percent).toBe(17);
  expect(() =>
    decode_machine_usage(key, { ...JSON.parse(JSON.stringify(usage(5))), backend_key: 'claude' }),
  ).toThrow();
  // An unsupported answer is not a failure. Through a real refresh it clears a stale offline
  // warning and leaves a reporting backend and other machines untouched.
  const machine_db = fixture();
  machine_db.write((tx) => seed_machine_lease(tx, ORIGINAL_MAC_MACHINE_ID));
  const machine_state = new BackendStateStore(machine_db);
  const claude_key = parse_backend_instance_id('claude');
  const reporting: BackendUsageAdapter = { refresh: async () => usage(42) };
  let available = false;
  const card = (backend_key: typeof key): BackendSnapshot => ({ ...snapshot, backend_key });
  const runtime: BackendHttpRuntime = {
    database: machine_db,
    backend_state: machine_state,
    backend_ids: [key, claude_key],
    drivers: [],
    driver_of: () => null,
    reports_allowance_usage: () => false,
    backend_snapshots: {
      retained: () => snapshot,
      snapshot: async () => snapshot,
      snapshots: async () => [snapshot],
      update_backend: vi.fn(),
    },
    backend_usage: { refresh: vi.fn() },
    sign_in: () => null,
    settled: async () => {},
    machine_catalog: () => ({
      retained: (backend_key) => card(backend_key),
      snapshot: async (backend_key) => card(backend_key),
      identity: null,
      ready: true,
      owns_conversation: () => false,
    }),
    machine_backends: () => ({
      available,
      async request(request) {
        if (request.operation === 'capabilities')
          return { can_sign_in: false, reports_allowance_usage: request.backend_key === key };
        if (request.operation !== 'refresh_usage') return {};
        // The reporting backend has a reader; the other is a known active backend with none.
        const source =
          request.backend_key === key
            ? { allowance_usage: reporting, status: {} as never }
            : { status: {} as never };
        return run_backend_request(request, source);
      },
    }),
  };
  // The non-reporting backend also carried a stale warning on another machine.
  machine_state.keep_usage_result(
    {
      backend_key: claude_key,
      outcome: 'unavailable',
      detail: 'off',
      observed_at: null,
      windows: [],
    },
    HOME_MACHINE_ID,
    claude_key,
  );
  // Offline: both backends on this machine keep a genuine unavailable warning.
  await refresh_backend_usage(runtime, ORIGINAL_MAC_MACHINE_ID, key, key);
  await refresh_backend_usage(runtime, ORIGINAL_MAC_MACHINE_ID, claude_key, claude_key);
  expect(machine_state.read_failed_usage(key, ORIGINAL_MAC_MACHINE_ID, key)?.outcome).toBe(
    'unavailable',
  );
  expect(
    machine_state.read_failed_usage(claude_key, ORIGINAL_MAC_MACHINE_ID, claude_key)?.outcome,
  ).toBe('unavailable');
  // Reconnect: the reporting backend restores figures; the non-reporting backend clears, and only
  // on its own machine and backend.
  available = true;
  await refresh_backend_usage(runtime, ORIGINAL_MAC_MACHINE_ID, key, key);
  await refresh_backend_usage(runtime, ORIGINAL_MAC_MACHINE_ID, claude_key, claude_key);
  expect(
    machine_state.read_usage(key, ORIGINAL_MAC_MACHINE_ID, key)?.windows[0]?.used_percent,
  ).toBe(42);
  expect(machine_state.read_failed_usage(key, ORIGINAL_MAC_MACHINE_ID, key)).toBeNull();
  expect(
    machine_state.read_failed_usage(claude_key, ORIGINAL_MAC_MACHINE_ID, claude_key),
  ).toBeNull();
  expect(machine_state.read_usage(claude_key, ORIGINAL_MAC_MACHINE_ID, claude_key)).toBeNull();
  expect(machine_state.read_failed_usage(claude_key, HOME_MACHINE_ID, claude_key)?.outcome).toBe(
    'unavailable',
  );
  // The no-registry path lists built-in placeholders, not verified sources. A placeholder, even
  // for a backend that normally reports allowance, stays unavailable, so no stale failure clears.
  const placeholder_db = fixture();
  const no_registry = create_backend_runtime({
    database: placeholder_db,
    config: loadConfig(undefined, {
      REGULAR_STAFF_TEST_MODE: '1',
      REGULAR_STAFF_DB_PATH: fixture_path(placeholder_db),
    }),
    now: () => new Date(),
    environment: new RecordingBackendProbeEnvironment(),
  });
  try {
    expect((await no_registry.backend_usage.refresh(key)).outcome).toBe('unavailable');
  } finally {
    await no_registry.shutdown?.({ deadline: performance.now() / 1000 + 5 });
  }
});

test.each(['unavailable', 'unauthenticated', 'failed'] as const)(
  'a %s refresh is kept beside the last good figures until the next success',
  (outcome) => {
    const state = new BackendStateStore(fixture());
    const failure = { backend_key: key, outcome, detail: 'Why', observed_at: null, windows: [] };
    state.keep_usage_result(failure, ORIGINAL_MAC_MACHINE_ID, failure.backend_key);
    expect(state.read_usage(key, ORIGINAL_MAC_MACHINE_ID, key)).toBeNull();
    expect(state.read_failed_usage(key, ORIGINAL_MAC_MACHINE_ID, key)).toMatchObject({
      outcome,
      detail: 'Why',
    });
    state.keep_usage_result(usage(17), ORIGINAL_MAC_MACHINE_ID, key);
    expect(state.read_failed_usage(key, ORIGINAL_MAC_MACHINE_ID, key)).toBeNull();
    state.keep_usage_result(failure, ORIGINAL_MAC_MACHINE_ID, failure.backend_key);
    expect(state.read_failed_usage(key, ORIGINAL_MAC_MACHINE_ID, key)?.outcome).toBe(outcome);
    expect(state.read_usage(key, ORIGINAL_MAC_MACHINE_ID, key)?.windows[0]?.used_percent).toBe(17);
  },
);

test('relay stop retains a committed control until its mailbox withdrawal settles', async () => {
  const put = new Deferred<void>(),
    entered = new Deferred<void>(),
    withdrawal = new Deferred<void>();
  const withdraw = vi.fn(async () => {
    await withdrawal.promise;
    return true;
  });
  const relay = new HomeBackendControlRelay(
    {
      async put_backend_request() {
        entered.resolve();
        await put.promise;
        return {
          command_sequence: 1,
          command_id: 'control',
          created_at_vps_ms: 1,
          child_command: null,
          model_list_request: null,
        };
      },
      wait_result: vi.fn(),
      withdraw_waiting: withdraw,
    },
    { is_present: () => true, supports_backend_controls: () => true, takes_accounts: () => false },
  );
  const request = relay.request({ backend_key: key, operation: 'sign_in_start' });
  const refused = expect(request).rejects.toThrow('stopped');
  await entered.promise;
  let stopped = false;
  const stop = relay.stop({ deadline: performance.now() / 1000 + 5 }).then(() => {
    stopped = true;
  });
  put.resolve();
  await vi.waitFor(() => expect(withdraw).toHaveBeenCalledWith('control', 'delivery_withdrawn'));
  expect(stopped).toBe(false);
  withdrawal.resolve();
  await Promise.all([refused, stop]);
  await expect(relay.request({ backend_key: key, operation: 'sign_in_start' })).rejects.toThrow(
    'stopped',
  );
});

// The return URL contains a one-time provider code. The durable command must contain only a reference.
test('browser return addresses cross a one-time owner channel and never enter the mailbox payload', async () => {
  let command: Record<string, unknown> | undefined;
  const waiting = new Deferred<void>();
  const release = new Deferred<void>();
  const relay = new HomeBackendControlRelay(
    {
      async put_backend_request(request) {
        command = { ...request };
        waiting.resolve();
        return {
          command_sequence: 1,
          command_id: 'secret',
          created_at_vps_ms: 1,
          child_command: null,
          model_list_request: null,
        };
      },
      async wait_result() {
        await release.promise;
        return {
          command_id: 'secret',
          child_outcome: null,
          model_list: null,
          backend_result: { sign_in: null },
        };
      },
      async withdraw_waiting() {
        return false;
      },
    },
    { is_present: () => true, supports_backend_controls: () => true, takes_accounts: () => false },
  );
  const action = relay.submit_return_url(
    { backend_key: key },
    'session',
    'http://loopback/?code=one-time-secret',
  );
  await waiting.promise;
  expect(JSON.stringify(command)).not.toContain('one-time-secret');
  const secret_id = command!.secret_id as string;
  const other = new HomeBackendControlRelay(
    { put_backend_request: vi.fn(), wait_result: vi.fn(), withdraw_waiting: vi.fn() },
    { is_present: () => true, supports_backend_controls: () => true, takes_accounts: () => false },
  );
  expect(() => other.take_secret(secret_id)).toThrow('no longer available');
  expect(relay.take_secret(secret_id)).toBe('http://loopback/?code=one-time-secret');
  expect(() => relay.take_secret(secret_id)).toThrow('no longer available');
  release.resolve();
  await action;
  expect(() => relay.take_secret(secret_id)).toThrow('no longer available');
});

// An adjacent older executor accepts the lease but cannot decode the new mailbox payload.
test('a machine without control support receives no backend command', async () => {
  const put_backend_request = vi.fn();
  const relay = new HomeBackendControlRelay(
    { put_backend_request, wait_result: vi.fn(), withdraw_waiting: vi.fn() },
    { is_present: () => true, supports_backend_controls: () => false, takes_accounts: () => false },
  );
  expect(relay.available).toBe(false);
  await expect(relay.request({ backend_key: key, operation: 'sign_in_start' })).rejects.toThrow(
    'unavailable',
  );
  // Older machine code would answer for its own login.
  const older = new HomeBackendControlRelay(
    { put_backend_request, wait_result: vi.fn(), withdraw_waiting: vi.fn() },
    { is_present: () => true, supports_backend_controls: () => true, takes_accounts: () => false },
  );
  await expect(
    older.request({ backend_key: key, account_id: 'acc_work', operation: 'refresh_usage' }),
  ).rejects.toThrow('Update Regular Staff on this machine first.');
  expect(put_backend_request).not.toHaveBeenCalled();
});

// A machine reply must not turn a failed action into an HTTP success or an invalid status.
test('backend relay admits only the statuses its provider control protocol defines', async () => {
  the_wire_schema_is_valid();
  a_broken_wire_value_is_refused_with_its_reason();
  let status = 200;
  const relay = new HomeBackendControlRelay(
    {
      async put_backend_request() {
        return {
          command_sequence: 1,
          command_id: 'error',
          created_at_vps_ms: 1,
          child_command: null,
          model_list_request: null,
        };
      },
      async wait_result() {
        return {
          command_id: 'error',
          child_outcome: null,
          model_list: null,
          backend_result: { error: { status, message: 'Provider refused' } },
        };
      },
      async withdraw_waiting() {
        return false;
      },
    },
    { is_present: () => true, supports_backend_controls: () => true, takes_accounts: () => false },
  );
  const action = () => relay.request({ backend_key: key, operation: 'sign_in_start' });
  await expect(action()).rejects.toMatchObject({ statusCode: 502 });
  status = 422;
  await expect(action()).rejects.toMatchObject({ statusCode: 422 });
});

// Gap: sign-in/allowance relay tests do not prove that an update reaches the machine's
// account command, retains the established result, or preserves its command deadline without an aggregate cutoff.
// This uses the existing relay boundary and a recording environment, with no browser or host.
test('provider update crosses the backend relay and executes in the machine account environment', async () => {
  const environment = new RecordingBackendProbeEnvironment();
  const command = ['/machine/account/bin/codex', 'update'];
  environment.executables.set('codex', command[0]);
  environment.outcomes.set(JSON.stringify(command), {
    exit_code: 0,
    standard_output: 'machine updated',
    standard_error: '',
  });
  const snapshots = new BackendSnapshotService({
    environment,
    sources: [
      {
        instance_id: key,
        executable_name: 'codex',
        status: {
          version_detects_upgrade: false,
          async probe() {
            return {
              ...snapshot,
              version: environment.commands.length ? '2' : '1',
              update_advisory: {
                install_method: 'native',
                update_command: command,
                latest_version: '2',
                update_available: true,
                detail: 'Update the machine CLI.',
              },
            };
          },
        },
      },
    ],
  });
  let admitted!: BackendRequest;
  const withdraw = vi.fn(async () => false);
  let wait_seconds: number | null | undefined;
  const database = fixture();
  const peer_at_version = (protocol_version: number) => {
    database.write((tx) =>
      tx.run(
        "UPDATE machine_presence SET identity_json=json_set(identity_json,'$.protocol_version',?),lease_json=json_set(lease_json,'$.backend_controls',json('true'),'$.identity.protocol_version',?) WHERE machine_id=?",
        [protocol_version, protocol_version, HOME_MACHINE_ID],
      ),
    );
    return new MachinePresenceService(database, {} as never, {
      machine_id: HOME_MACHINE_ID,
      changes: new ChangeSignal(),
    });
  };
  let peer = peer_at_version(26);
  const relay = new HomeBackendControlRelay(
    {
      async put_backend_request(request) {
        admitted = decode_value(request, 'BackendRequest');
        return {
          command_sequence: 1,
          command_id: 'update',
          created_at_vps_ms: 1,
          child_command: null,
          model_list_request: null,
          backend_request: admitted,
        };
      },
      async wait_result(_id, seconds, options) {
        wait_seconds = seconds;
        if (admitted?.operation === 'sign_in_start') return null;
        return {
          command_id: 'update',
          child_outcome: null,
          model_list: null,
          backend_result: await run_backend_request(admitted, undefined, {
            signal: options?.signal,
            snapshots,
          }),
        };
      },
      withdraw_waiting: withdraw,
    },
    {
      is_present: () => peer.is_present(),
      supports_backend_controls: (operation) => peer.supports_backend_controls(operation),
      takes_accounts: () => peer.takes_accounts(),
    },
  );
  await expect(
    relay.request({ backend_key: key, operation: 'update_backend' }),
  ).rejects.toMatchObject({
    statusCode: 503,
    message: 'Update machine code before you update a provider CLI.',
  });
  expect(admitted).toBeUndefined();
  await expect(
    relay.request({ backend_key: key, operation: 'capabilities' }),
  ).resolves.toMatchObject({ can_sign_in: false });
  expect(wait_seconds).toBe(60);
  // The web app reads 504 as "it can still run", and any other refusal as "it did not start".
  for (const [taken_back, statusCode] of [
    [false, 504],
    [true, 503],
  ] as const) {
    withdraw.mockResolvedValueOnce(taken_back);
    await expect(
      relay.request({ backend_key: key, operation: 'sign_in_start' }),
    ).rejects.toMatchObject({ statusCode });
  }
  expect(environment.commands).toEqual([]);
  peer = peer_at_version(27);
  const result = decode_machine_update(
    await relay.request({ backend_key: key, operation: 'update_backend' }),
  );
  expect(result).toEqual({
    outcome: 'succeeded',
    detail: 'Updated to 2.',
    output_tail: 'machine updated',
  });
  expect(environment.commands).toEqual([command]);
  expect(wait_seconds).toBeNull();
  expect(withdraw).toHaveBeenCalledWith('update', 'delivery_withdrawn');
});

// A route-only fake catalog cannot see the relay's commands, so this drives the real relay with
// the existing SQL fixture. It turns around the two stale-card reproductions: a plain read of an
// old card never asked the machine, and a failed forced read answered the old card as fresh.
test('a fresh card admits no command, an old card is read again, and a failed read is marked', async () => {
  const database = fixture();
  const put = vi.fn(async () => ({ command_id: 'catalog' }) as never);
  let answer: unknown = { model_list: snapshot };
  const relay = new HomeCatalogRelay(
    database,
    { owns_conversation: () => false },
    {
      machine_id: HOME_MACHINE_ID,
      current_identity: () => null,
      is_present: () => true,
    },
    {
      put_model_list_request: put,
      wait_result: async () => answer as never,
      withdraw_waiting: vi.fn(),
    },
  );
  const card = () => new BackendStateStore(database).read_card(key, HOME_MACHINE_ID, key);
  // On a machine that uses the sign-ins of the home, only an agent that works there is asked.
  const opus = { model_id: 'opus', display_name: 'Opus' };
  const models = [{ ...opus, reasoning_effort_options: [], default_reasoning_effort: null }];
  const offers = async (backend_key?: string) => [{ backend_key: backend_key!, models }];
  bind_cloud_computers(database, { offers } as never);
  const { id } = create(database);
  database.write((tx) => {
    tx.run('INSERT INTO agent_sign_in_machines(machine_id) VALUES(?)', [HOME_MACHINE_ID]);
    tx.run('UPDATE tickets SET employee_backend=? WHERE id=?', [key, id]);
  });
  const claude = parse_backend_instance_id('claude');
  const other = await relay.snapshot(claude, { account_id: claude });
  expect(other).toMatchObject({ installed: true, default_model_id: 'opus' });
  expect(put).not.toHaveBeenCalled();
  expect(await relay.snapshot(key, { account_id: key })).toMatchObject(snapshot);
  expect(put).toHaveBeenCalledOnce();
  put.mockClear();
  expect(await relay.snapshot(key, { account_id: key })).toMatchObject(snapshot);
  expect(put).not.toHaveBeenCalled();

  const old = new Date(Date.now() - CARD_REREAD_AFTER_MS - 1000);
  database.write((tx) =>
    tx.run('UPDATE machine_backend_snapshots SET read_at=? WHERE backend_key=?', [
      old.toISOString(),
      key,
    ]),
  );
  const moved = { ...snapshot, identity: { ...snapshot.identity!, account_label: 'new@x' } };
  answer = { model_list: moved };
  expect((await relay.snapshot(key, { account_id: key })).identity?.account_label).toBe(
    'Machine account',
  );
  expect(put).toHaveBeenCalledExactlyOnceWith({ backend_key: key, refresh: false });
  await vi.waitFor(() => expect(relay.retained(key, key)?.identity?.account_label).toBe('new@x'));
  const read_at = card().read_at!;
  expect(read_at.getTime()).toBeGreaterThan(old.getTime());

  answer = null;
  const kept = await relay.snapshot(key, { account_id: key, refresh: true });
  expect(kept.identity?.account_label).toBe('new@x');
  expect(card()).toEqual({
    read_at,
    refresh_failure: { failed_at: expect.any(Date), reason: 'The machine did not answer in time.' },
  });
  // Refresh joins the pending read. Setup alone replaces it.
  put.mockClear();
  const held = Promise.withResolvers<unknown>();
  answer = held.promise;
  const earlier = relay.snapshot(key, { account_id: key, refresh: true });
  await Promise.resolve();
  expect(relay.reading(key, key)).toBe(true);
  const joined = relay.snapshot(key, { account_id: key, refresh: true });
  expect(put).toHaveBeenCalledOnce();
  const installed = {
    ...moved,
    version: '2',
    identity: { ...moved.identity, account_label: 'after install' },
  };
  answer = { model_list: installed };
  expect(
    await relay.snapshot(key, { account_id: key, refresh: true, after_change: true }),
  ).toMatchObject(installed);
  held.resolve({ model_list: moved });
  await Promise.all([earlier, joined]);
  expect(relay.reading(key, key)).toBe(false);
  expect(relay.retained(key, key)).toMatchObject(installed);
  expect(card().refresh_failure).toBeNull();
  database.write((tx) =>
    tx.run('UPDATE machine_backend_snapshots SET read_at=? WHERE backend_key=?', [
      old.toISOString(),
      key,
    ]),
  );
  const background = Promise.withResolvers<unknown>();
  answer = background.promise;
  expect(await relay.snapshot(key, { account_id: key })).toMatchObject(installed);
  expect(put).toHaveBeenLastCalledWith({ backend_key: key, refresh: false });
  answer = { model_list: moved };
  const fresh = relay.snapshot(key, { account_id: key, refresh: true, after_change: true });
  expect(put).toHaveBeenLastCalledWith({ backend_key: key, refresh: true });
  expect(await fresh).toMatchObject(moved);
  background.resolve({ model_list: installed });

  // Older machine code would answer for its own login, so it is not asked for another account.
  database.write((tx) => tx.run('DELETE FROM agent_sign_in_machines'));
  put.mockClear();
  answer = { model_list: installed };
  expect((await relay.snapshot(key, { account_id: 'acc_work' })).identity).toBeNull();
  expect(put).not.toHaveBeenCalled();
  database.write((tx) => {
    seed_machine_lease(tx, HOME_MACHINE_ID);
    tx.run(
      "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.agent_accounts',json('true'))",
    );
  });
  expect(await relay.snapshot(key, { account_id: 'acc_work' })).toMatchObject(installed);
  expect(put).toHaveBeenCalledExactlyOnceWith({
    backend_key: key,
    account_id: 'acc_work',
    refresh: false,
  });
  expect(relay.retained(key, key)).toMatchObject(moved);
  // A machine without the login of an account gives no answer. The account stays "Not signed in".
  answer = { model_list: null };
  await relay.snapshot(key, { account_id: 'acc_team', refresh: true });
  expect(relay.retained(key, 'acc_team')).toBeNull();
  await relay.stop({ deadline: performance.now() / 1000 + 5 });
});

// Gap: saved false values, provider changes, and old-incarnation replies are invisible
// to the ordinary positive card fixture. The existing database fixture proves each boundary.
test('capability facts distinguish missing and false and reject stale machine replies', () => {
  const database = fixture();
  const state = new BackendStateStore(database);
  const value = { can_sign_in: false, reports_allowance_usage: false };
  expect(state.read_machine_capabilities(HOME_MACHINE_ID, key)).toBeNull();
  const initial = state.capability_source(HOME_MACHINE_ID, key);
  expect(state.keep_machine_capabilities(HOME_MACHINE_ID, key, value, initial)).toBe(true);
  expect(state.read_machine_capabilities(HOME_MACHINE_ID, key)).toEqual(value);
  expect(state.read_machine_capabilities(ORIGINAL_MAC_MACHINE_ID, key)).toBeNull();
  database.write((tx) =>
    save_machine_model_list(tx, HOME_MACHINE_ID, snapshot, snapshot.backend_key),
  );
  const provider = state.capability_source(HOME_MACHINE_ID, key);
  expect(provider).not.toBe(initial);
  expect(state.capabilities_current(HOME_MACHINE_ID, key, provider)).toBe(false);
  expect(state.keep_machine_capabilities(HOME_MACHINE_ID, key, value, provider)).toBe(true);
  database.write((tx) =>
    tx.run('UPDATE machine_presence SET continuous_since_ms=123 WHERE machine_id=?', [
      HOME_MACHINE_ID,
    ]),
  );
  const reconnected = state.capability_source(HOME_MACHINE_ID, key);
  expect(reconnected).not.toBe(provider);
  expect(
    state.keep_machine_capabilities(
      HOME_MACHINE_ID,
      key,
      { can_sign_in: true, reports_allowance_usage: true },
      provider,
    ),
  ).toBe(false);
  expect(state.read_machine_capabilities(HOME_MACHINE_ID, key)).toEqual(value);
  expect(state.capabilities_current(HOME_MACHINE_ID, key, reconnected)).toBe(false);
});

// Risk: the 22 Nov regression. Antigravity's family buckets collided on one stored key (HTTP 500
// on VPS 1, duplicate ids on Mac 1), an untouched bucket without a reset was dropped, the Claude
// Group window was dropped against three Group catalog models, and one backend a machine could
// not answer for failed the whole refresh. The adapters run for real, behind the executor's own
// serialization, so the proof covers adapter, wire, store, Limits and cards on both machines.
// A family window must not cover a model another window names exactly (Gemini and Gemini Green).
test.each([HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID])(
  'machine %s refresh keeps every Antigravity bucket and the Group window when Codex fails',
  async (machine_id) => {
    const claude_key = parse_backend_instance_id('claude');
    const antigravity_key = parse_backend_instance_id('antigravity');
    const silent_key = parse_backend_instance_id('opencode');
    const reset = '2026-11-30T21:02:00Z';
    const bucket = (id: string, window: string, remaining: number, at: string) => ({
      id,
      window,
      remaining_fraction: remaining,
      reset_time: at,
    });
    // As agy 1.5.18 printed on 26 Nov: the untouched Claude and GPT buckets answer the epoch.
    const epoch = '1970-01-01T00:00:00Z';
    const usage = JSON.stringify({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                bucket('gemini-weekly', 'weekly', 0.62, reset),
                bucket('gemini-5h', '5h', 0.65, reset),
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [bucket('3p-weekly', 'weekly', 1, epoch), bucket('3p-5h', '5h', 1, epoch)],
            },
            {
              name: 'Gemini Green',
              buckets: [bucket('gemini-argon-wtu-weekly', 'weekly', 0.25, reset)],
            },
          ],
        },
      },
    });
    const sources = new Map<string, BackendUsageAdapter>([
      [
        antigravity_key,
        new AntigravityUsageAdapter({
          run_usage: async () => usage,
          now: () => new Date('2026-11-26T00:30:00Z'),
        }),
      ],
      [
        claude_key,
        // The CLI's get_usage answer as on 26 Nov: no 5-hour window, a weekly and Group's.
        new ClaudeUsageAdapter({
          read_usage: async () => ({
            rate_limits_available: true,
            rate_limits: {
              five_hour: null,
              seven_day: { utilization: 79, resets_at: '2026-11-28T15:00:00Z' },
              model_scoped: [
                { display_name: 'Group', utilization: 23, resets_at: '2026-11-28T15:00:00Z' },
              ],
            },
          }),
          now: () => new Date('2026-11-26T00:30:00Z'),
        }),
      ],
    ]);
    const model = (model_id: string, display_name: string) => ({
      ...snapshot.available_models[0]!,
      model_id,
      display_name,
    });
    const cards = new Map<string, BackendSnapshot>([
      [key, snapshot],
      [
        claude_key,
        {
          ...snapshot,
          backend_key: claude_key,
          available_models: [
            model('sample-group-9', 'Group 9'),
            model('sample-group-9-1', 'Group 9.1'),
            model('sample-group-9-2', 'Group 9.2'),
            model('sample-other', 'Separate'),
          ],
        },
      ],
      [
        antigravity_key,
        {
          ...snapshot,
          backend_key: antigravity_key,
          available_models: [
            model('sample-blue', 'Gemini Blue'),
            model('sample-green', 'Gemini Green'),
          ],
        },
      ],
      [silent_key, { ...snapshot, backend_key: silent_key }],
    ]);
    const database = fixture();
    database.write((tx) => seed_machine_lease(tx, machine_id));
    const state = new BackendStateStore(database);
    const backend_ids = [key, claude_key, antigravity_key, silent_key];
    let codex_answer: Promise<void> | undefined;
    const usage_asked: string[] = [];
    // Older servers saved this for each backend that does not report usage.
    state.keep_usage_result(
      {
        backend_key: silent_key,
        outcome: 'unavailable',
        detail: 'This backend does not report allowance.',
        observed_at: null,
        windows: [],
      },
      machine_id,
      silent_key,
    );
    const runtime: BackendHttpRuntime = {
      database,
      backend_state: state,
      backend_ids,
      drivers: [],
      driver_of: () => null,
      reports_allowance_usage: () => true,
      backend_snapshots: {
        retained: () => snapshot,
        snapshot: async () => snapshot,
        snapshots: async () => [snapshot],
        update_backend: vi.fn(),
      },
      backend_usage: { refresh: vi.fn() },
      sign_in: () => null,
      settled: async () => {},
      machine_catalog: () => ({
        retained: (backend_key) => cards.get(backend_key)!,
        snapshot: async (backend_key) => cards.get(backend_key)!,
        identity: null,
        ready: true,
        owns_conversation: () => false,
      }),
      machine_backends: (id) =>
        id !== machine_id
          ? null
          : {
              available: true,
              async request(request) {
                if (request.operation === 'capabilities')
                  return {
                    can_sign_in: false,
                    reports_allowance_usage: request.backend_key !== silent_key,
                  };
                if (request.operation !== 'refresh_usage') return {};
                usage_asked.push(request.account_id ?? request.backend_key);
                if (request.backend_key === key) {
                  await codex_answer;
                  throw new Error('Codex did not answer');
                }
                const allowance_usage = sources.get(request.backend_key)!;
                return run_backend_request(request, { allowance_usage, status: {} as never });
              },
            },
    };
    const usage_runtime: UsageHttpRuntime = {
      conversation_runtime_available: true,
      backend_ids,
      backend_state: state,
      recorded_windows: new RecordedUsageWindows(),
      run: (operation) => operation(),
      announce: () => {},
      allowance_refresh: { backends: runtime },
    };
    const app = await createApp(
      loadConfig(undefined, {
        REGULAR_STAFF_TEST_MODE: '1',
        REGULAR_STAFF_DB_PATH: fixture_path(database),
      }),
      {
        database,
        areas: [
          {
            prefix: '/api/conversation',
            routes: createBackendRoutes(runtime, {
              available: true,
              writes: new ConversationHttpWriteScope(),
            }),
          },
          { prefix: '/api/conversation/usage', routes: createUsageRoutes(usage_runtime) },
          { prefix: '/api', routes: refresh_route(usage_runtime) },
        ],
      },
    );
    try {
      // Risk: on a new installation, Refresh finds no program until a page reads the programs.
      await app.inject({ method: 'POST', url: '/api/conversation/usage/refresh' });
      await vi.waitFor(() => expect(state.usage_refresh.view().members).toEqual([]));
      expect(usage_asked).toEqual([key, claude_key, antigravity_key]);
      usage_asked.length = 0;
      const refreshed = await app.inject({
        method: 'POST',
        url: `/api/conversation/backends/refresh?machine_id=${machine_id}`,
      });
      expect(refreshed.statusCode).toBe(200);
      expect(refreshed.json().usage_outcomes).toEqual([
        { backend_key: 'codex', outcome: 'failed', detail: expect.any(String) },
        { backend_key: 'claude', outcome: 'succeeded', detail: null },
        { backend_key: 'antigravity', outcome: 'succeeded', detail: null },
      ]);
      // Every model list is renewed. Only the backends that report usage are asked for it.
      expect(
        refreshed.json().backends.map((card: { backend_key: string }) => card.backend_key),
      ).toEqual(backend_ids);
      expect(usage_asked).toEqual([key, claude_key, antigravity_key]);
      const limits = (
        await app.inject({
          method: 'GET',
          url: `/api/conversation/usage/limits?machine_id=${machine_id}`,
        })
      ).json();
      expect(Object.keys(limits)).toEqual(['claude', 'antigravity']);
      const rows = (backend: string) =>
        limits[backend].windows.map((window: Record<string, unknown>) => [
          window.id,
          window.label,
          window.usedPercent,
          window.resetsAt ?? null,
        ]);
      expect(rows('antigravity')).toEqual([
        ['gemini-weekly', '7 days · Gemini', 38, '2026-11-30T21:02:00Z'],
        ['gemini-5h', '5 hours · Gemini', 35, '2026-11-30T21:02:00Z'],
        ['3p-weekly', '7 days · Claude and GPT', 0, null],
        ['3p-5h', '5 hours · Claude and GPT', 0, null],
        ['gemini-argon-wtu-weekly', '7 days · Gemini Green', 75, '2026-11-30T21:02:00Z'],
      ]);
      expect(rows('claude')).toEqual([
        ['seven_day', '7 days', 79, '2026-11-28T15:00:00Z'],
        ['seven_day_group', '7 days · Group', 23, '2026-11-28T15:00:00Z'],
      ]);
      // Without a machine, Limits reads every machine's observation with the account its card
      // names now. A later card for another account marks the figures as the previous account's.
      database.write((tx) =>
        save_machine_model_list(
          tx,
          machine_id,
          {
            ...cards.get(claude_key)!,
            identity: { ...snapshot.identity!, account_label: 'other@example.com' },
          },
          cards.get(claude_key)!.backend_key,
        ),
      );
      const every = (
        await app.inject({ method: 'GET', url: '/api/conversation/usage/limits' })
      ).json();
      expect(
        every.readings.map((reading: Record<string, unknown>) => [
          reading.machine_id,
          reading.backend_key,
          reading.account_label,
          reading.previous_account_label,
        ]),
      ).toEqual([
        [machine_id, 'claude', 'other@example.com', 'Machine account'],
        [machine_id, 'antigravity', 'Machine account', null],
      ]);
      expect(every.readings[0].machine_name).toEqual(expect.any(String));
      expect(every.failures).toEqual([
        {
          machine_id,
          machine_name: expect.any(String),
          backend_key: 'codex',
          outcome: 'failed',
          detail: expect.any(String),
          failed_at: expect.any(String),
        },
      ]);
      expect(every.readings[0].limits).toEqual(limits.claude);
      // The one refresh asks the same backends, and the saved row of the other one never shows.
      usage_asked.length = 0;
      await app.inject({ method: 'POST', url: '/api/conversation/usage/refresh' });
      await vi.waitFor(() => expect(state.usage_refresh.view().members).toEqual([]));
      expect(usage_asked).toEqual([key, claude_key, antigravity_key]);
      const { accounts } = (
        await app.inject({ method: 'GET', url: '/api/conversation/usage/accounts' })
      ).json();
      expect(
        new Set(accounts.map((account: { backend_key: string }) => account.backend_key)),
      ).toEqual(new Set([key, claude_key, antigravity_key]));
      database.write((tx) =>
        save_machine_model_list(
          tx,
          machine_id,
          cards.get(claude_key)!,
          cards.get(claude_key)!.backend_key,
        ),
      );
      // Risk: a Manager takes an old figure for a new one. The list asks again, joins the run under
      // way, and names the machine that stays silent after 15 seconds.
      database.write((tx) => {
        add_first_accounts(tx, 0);
        for (const program of [key, antigravity_key])
          save_machine_model_list(
            tx,
            machine_id,
            cards.get(program)!,
            cards.get(program)!.backend_key,
          );
      });
      const list_accounts = async () => {
        const answer = await app.inject({ method: 'POST', url: '/api/agent-accounts/refresh' });
        expect(answer.statusCode, answer.body).toBe(200);
        const place = (program: string) =>
          (answer.json() as AccountList).accounts
            .find((account) => account.program === program)!
            .machines.find((machine) => machine.machine_id === machine_id)!;
        return {
          claude: place(claude_key),
          codex: place(key),
          list: answer.json() as AccountList,
          text: account_list_text(answer.json()),
        };
      };
      usage_asked.length = 0;
      const answered = await list_accounts();
      expect(usage_asked).toEqual([key, claude_key, antigravity_key]);
      expect(answered.claude).toMatchObject({
        sign_in: 'signed_in',
        answered: true,
        usage: {
          observed_at: '2026-11-26T00:30:00Z',
          age_seconds: expect.any(Number),
          windows: [
            { kind: 'seven_day', model_id: null, remaining_percent: 21 },
            { kind: 'seven_day', model_id: 'Group', remaining_percent: 77 },
          ],
        },
      });
      expect(answered.codex).toMatchObject({ answered: true, usage: { observed_at: null } });
      // A full account is the one to choose at a limit, so a limit that nobody used must show.
      expect(answered.text).toMatch(
        /5 hours · Claude and GPT: 100% left, not started \(\d+ days old\)/,
      );
      expect(answered.text).toMatch(/7 days · Gemini: 62% left, resets 2026-11-30T21:02:00Z/);
      expect(answered.text.match(/How much is left: not known/g)).toHaveLength(1);
      const empty = { ...answered.claude, usage: { ...answered.claude.usage!, windows: [] } };
      const [account] = answered.list.accounts;
      expect(account_list_text({ accounts: [{ ...account!, machines: [empty] }] })).toMatch(
        /No figures yet\. A new account can look like this\. \(\d+ days old\)/,
      );
      const silent = new Deferred<void>();
      codex_answer = silent.promise;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const listed = list_accounts();
        await vi.waitFor(() => expect(state.usage_refresh.view().pending.size).toBe(1));
        await vi.advanceTimersByTimeAsync(15_000);
        const late = await listed;
        expect([late.claude.answered, late.codex.answered]).toEqual([true, false]);
      } finally {
        vi.useRealTimers();
        silent.resolve();
      }
      await vi.waitFor(() => expect(state.usage_refresh.view().members).toEqual([]));
      // A family window covers each model of its family that no window names exactly, and
      // cards leave out a window with no reset time.
      const backends = (
        await app.inject({
          method: 'GET',
          url: `/api/conversation/backends?machine_id=${machine_id}`,
        })
      ).json().backends;
      // Machines of one account can list different models. The picker shows them on each machine.
      const other_list = (account_label: string, ...ids: string[]) => ({
        ...snapshot,
        backend_key: claude_key,
        identity: { ...snapshot.identity!, account_label },
        available_models: ids.map((model_id) => ({ ...snapshot.available_models[0]!, model_id })),
      });
      const picker = async () =>
        (
          await app.inject({
            method: 'GET',
            url: `/api/conversation/backends?machine_id=${machine_id}`,
          })
        )
          .json()
          .backends.find((value: { backend_key: string }) => value.backend_key === 'claude')
          .available_models.map((model: { model_id: string }) => model.model_id);
      const own = await picker();
      const other_machine =
        machine_id === HOME_MACHINE_ID ? ORIGINAL_MAC_MACHINE_ID : HOME_MACHINE_ID;
      const list = (account: string) =>
        database.write((tx) =>
          save_machine_model_list(
            tx,
            other_machine,
            other_list(account, 'sample-lone', 'sample-group-9'),
            other_list(account, 'sample-lone', 'sample-group-9').backend_key,
          ),
        );
      list('other@example.com');
      expect(await picker()).toEqual(own);
      list('Machine account');
      expect(await picker()).toEqual([...own, 'sample-lone']);
      database.write((tx) =>
        tx.run('DELETE FROM machine_backend_snapshots WHERE machine_id=? AND backend_key=?', [
          other_machine,
          claude_key,
        ]),
      );
      const covered = (backend: string) =>
        backends
          .find((value: { backend_key: string }) => value.backend_key === backend)
          .cached_usage.windows.map((window: { model_id: string; model_ids: string[] }) => [
            window.model_id,
            window.model_ids,
          ]);
      expect(covered('claude')).toEqual([
        [null, []],
        ['Group', ['sample-group-9', 'sample-group-9-1', 'sample-group-9-2']],
      ]);
      expect(covered('antigravity')).toEqual([
        ['Gemini', ['sample-blue']],
        ['Gemini', ['sample-blue']],
        ['Gemini Green', ['sample-green']],
      ]);
      database.write((tx) =>
        save_machine_model_list(
          tx,
          machine_id,
          {
            ...cards.get(claude_key)!,
            identity: { ...snapshot.identity!, account_label: 'other@example.com' },
          },
          cards.get(claude_key)!.backend_key,
        ),
      );
      // After a failed card read, the card's account stays current and marked failed; it is never
      // stamped on the new figures.
      database.write((tx) =>
        keep_backend_card_failure(
          tx,
          machine_id,
          claude_key,
          'The machine did not answer in time.',
          claude_key,
        ),
      );
      await app.inject({
        method: 'POST',
        url: `/api/conversation/backends/refresh?machine_id=${machine_id}`,
      });
      const after_failure = (
        await app.inject({ method: 'GET', url: '/api/conversation/usage/limits' })
      ).json().readings[0];
      expect(after_failure).toMatchObject({
        backend_key: 'claude',
        account_label: 'other@example.com',
        previous_account_label: null,
        card_read_at: expect.any(String),
        card_refresh_failure: { reason: 'The machine did not answer in time.' },
      });
      // Older machine code gives the figures of its own login for each account.
      const { account_id: work } = database.write((tx) =>
        add_account(tx, { program: claude_key, name: 'Work', now: 1 }),
      );
      const refresh_usage = async (url: string) => {
        usage_asked.length = 0;
        const answer = await app.inject({ method: 'POST', url });
        await vi.waitFor(() => expect(state.usage_refresh.view().members).toEqual([]));
        return answer.json();
      };
      await refresh_usage('/api/conversation/usage/refresh');
      expect(usage_asked).toEqual([key, claude_key, antigravity_key]);
      expect(state.read_usage(claude_key, machine_id, work)).toBeNull();
      database.write((tx) =>
        tx.run(
          "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.agent_accounts',json('true')) WHERE machine_id=?",
          [machine_id],
        ),
      );
      const both = await refresh_usage(
        `/api/conversation/backends/refresh?machine_id=${machine_id}`,
      );
      expect(new Set(usage_asked)).toEqual(new Set([key, claude_key, work, antigravity_key]));
      expect(state.read_usage(claude_key, machine_id, work)).not.toBeNull();
      // Older iPhone builds know one answer for each agent.
      expect(both.usage_outcomes).toHaveLength(3);
      // Reading the usage of every machine for each card made the picker slow.
      let usage_reads = 0;
      database.read((sql) =>
        new BackendPickerResources(runtime).capture(
          {
            ...sql,
            get: sql.get.bind(sql),
            all: (text: string, values?: never) => {
              if (text.includes('FULL JOIN') && !text.includes('WHERE backend_key=?'))
                usage_reads++;
              return sql.all(text, values);
            },
          } as typeof sql,
          {} as never,
          `/api/conversation/backends?machine_id=${machine_id}`,
        ),
      );
      expect(usage_reads).toBe(1);
    } finally {
      await app.close();
    }
  },
);

// Gap: allowance relay tests do not prove that a joined machine's recorded usage crosses the
// relay under the wire schema, or that older machine code is refused before any command exists.
// This reuses the SQL presence fixture and the real relay; the machine's scan is a stub.
test('a joined machine answers its recorded usage through the backend relay into the merged totals', async () => {
  const database = fixture();
  database.write((tx) => seed_machine_lease(tx, ORIGINAL_MAC_MACHINE_ID));
  // The presence service reads its record once, as each lease replaces it.
  const advertise = (recorded_usage: boolean) => {
    database.write((tx) =>
      tx.run(
        "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.backend_controls',json('true'),'$.recorded_usage',json(?)) WHERE machine_id=?",
        [String(recorded_usage), ORIGINAL_MAC_MACHINE_ID],
      ),
    );
    return new MachinePresenceService(database, {} as never, {
      machine_id: ORIGINAL_MAC_MACHINE_ID,
      changes: new ChangeSignal(),
    });
  };
  let peer = advertise(false);
  const summary = (hostId: string) => ({
    contractVersion: 5,
    readAt: '2026-11-26T10:00:00.000Z',
    timeZone: 'UTC',
    sinceDay: '2026-11-20',
    untilDay: '2026-11-26',
    buckets: [],
    sources: [
      {
        fingerprint: { hostId, provider: 'claude', resolvedHomePath: '/projects', volumeId: '1:2' },
        status: 'ok',
        scannedFiles: 1,
        skippedFiles: 0,
        malformedRecords: 0,
        distinctSessions: 1,
        message: null,
      },
    ],
    pricing: { status: 'unavailable', source: 'none', fetchedAt: null, knownModels: 0 },
    scanDurationMs: 3,
  });
  const machine_scan = vi.fn(async () => summary('mac-1') as never);
  let admitted: BackendRequest | undefined;
  let connected = true;
  let disconnects = false;
  // A first read of large transcripts outlasts one wait. Its late answer must still arrive.
  let unanswered_waits = 2;
  const relay = new HomeBackendControlRelay(
    {
      async put_backend_request(request) {
        admitted = decode_value(request, 'BackendRequest');
        return {
          command_sequence: 1,
          command_id: 'usage',
          created_at_vps_ms: 1,
          child_command: null,
          model_list_request: null,
          backend_request: admitted,
        };
      },
      async wait_result() {
        if (disconnects) connected = false;
        if (disconnects || unanswered_waits-- > 0) return null;
        return {
          command_id: 'usage',
          child_outcome: null,
          model_list: null,
          backend_result: await run_backend_request(admitted!, undefined, {
            recorded_usage: { readSummary: machine_scan },
          }),
        };
      },
      withdraw_waiting: vi.fn(async () => false),
    },
    {
      is_present: () => connected && peer.is_present(),
      supports_backend_controls: (operation) => peer.supports_backend_controls(operation),
      takes_accounts: () => peer.takes_accounts(),
    },
  );
  const recorded_windows = new RecordedUsageWindows();
  const home_scan = vi.fn(async () => summary('vps-1') as never);
  const running: Promise<void>[] = [];
  const app = await createApp(
    loadConfig(undefined, {
      REGULAR_STAFF_TEST_MODE: '1',
      REGULAR_STAFF_DB_PATH: fixture_path(database),
    }),
    {
      database,
      areas: [
        {
          prefix: '/api',
          routes: createResourceRoutes([new RecordedUsageResources(recorded_windows)]),
        },
        {
          prefix: '/api/conversation/usage',
          routes: createUsageRoutes({
            conversation_runtime_available: true,
            backend_ids: [],
            backend_state: null,
            recorded_windows,
            announce: () => {},
            run: async (operation) => void running.push(operation()),
            machine_backends: (id) =>
              id === ORIGINAL_MAC_MACHINE_ID
                ? relay
                : { available: true, request: async () => home_scan() },
          }),
        },
      ],
    },
  );
  // Two apps can spell one window in two ways. The server holds it once, so nobody scans twice.
  const window = '?untilDay=2026-11-26&sinceDay=2026-11-20&timeZone=Europe/Amsterdam';
  const key =
    '/api/conversation/usage/recorded?sinceDay=2026-11-20&untilDay=2026-11-26&timeZone=Europe%2FAmsterdam';
  const body_url = `/api/resource-body?key=${encodeURIComponent(key)}`;
  const versions_url = `/api/resource-versions?keys=${encodeURIComponent(JSON.stringify([key]))}`;
  const mac = (response: { json(): any }) =>
    response.json().body.machines.find((item: any) => item.machine_id === ORIGINAL_MAC_MACHINE_ID);
  const ask = async (call: 'open' | 'refresh') => {
    const answer = await app.inject({
      method: 'POST',
      url: `/api/conversation/usage/recorded/${call}${window}`,
    });
    await Promise.all(running);
    return answer;
  };
  try {
    // A window that no page opened, as after a restart, is a normal answer that says so. The
    // iPhone reads a 404 or a missing revision as an old server. The read starts no scan.
    const unheld = (await app.inject({ url: body_url })).json();
    expect(unheld).toMatchObject({ key, body: { held: false, summary: null, machines: [] } });
    expect((await app.inject({ url: versions_url })).json().resources).toEqual([
      { key, revision: unheld.revision },
    ]);
    expect(home_scan).not.toHaveBeenCalled();

    const opened = await ask('open');
    expect(opened.statusCode).toBe(200);
    expect(opened.json()).toMatchObject({ held: true, summary: null });
    expect(opened.json().machines.map((item: any) => item.state)).toEqual(['reading', 'reading']);
    const old_code = await app.inject({ url: body_url });
    expect(mac(old_code)).toMatchObject({ state: 'missing', checking: false });
    expect(mac(old_code).notice).toContain(
      'is not in these totals. Update machine code before you read its recorded usage.',
    );
    expect(admitted).toBeUndefined();

    peer = advertise(true);
    expect((await ask('refresh')).statusCode).toBe(200);
    const merged = await app.inject({ url: body_url });
    expect(merged.json().revision).not.toBe(old_code.json().revision);
    expect(mac(merged)).toMatchObject({ state: 'included', notice: null });
    expect(
      merged
        .json()
        .body.summary.sources.map((source: any) => source.fingerprint.hostId)
        .sort(),
    ).toEqual(['mac-1', 'vps-1']);
    expect(machine_scan).toHaveBeenCalledWith({
      sinceDay: '2026-11-20',
      untilDay: '2026-11-26',
      timeZone: 'Europe/Amsterdam',
      resolution: 'day',
    });
    // Reads after a signal scan nothing.
    expect(home_scan).toHaveBeenCalledTimes(2);
    expect(machine_scan).toHaveBeenCalledTimes(1);
    // A machine that disconnects ends the wait, and the page names it.
    disconnects = true;
    await ask('refresh');
    expect(mac(await app.inject({ url: body_url })).notice).toContain('did not answer');
    // The installed iPhone app reads the home's own totals here, in their old shape.
    const home = await app.inject({ url: `/api/conversation/usage/summary${window}` });
    expect(home.json()).toEqual(summary('vps-1'));
  } finally {
    await app.close();
  }
});
