/**
 * Unsupported Home support must refuse before any outbox publication, for send-back and for the
 * generic agent request.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as retry_wait } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { executor_response } from '../../../cli/http.ts';
import { CliFailure } from '../../../cli/errors.ts';
import { CliCommand } from '../../../cli/declarations.ts';
import { AgentGateway } from './gateway.ts';
import { cli_mutation } from '../ipc_client.ts';
import { encode_bounded, ExecutorValidationError } from '../../protocol.ts';
import { OutboxStore } from '../storage/outbox.ts';
import { ExecutorHttpError } from '../transport/errors.ts';
import type { GatewayOptions } from './contracts.ts';
import { GatewayOutbox } from './outbox.ts';
import type { MachineRunningChild } from '../runner/contracts.ts';
import type {
  ExecutorIdentity,
  JsonObject,
  IpcRequest,
  AcceptanceReceipt,
  IpcResponse,
} from '../../wire.generated.ts';
import { NEAR_DOOR } from '../../../connections/testing/near_door.ts';

// The read retry waits through timers/promises, which fake timers do not reach.
vi.mock('node:timers/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:timers/promises')>();
  return { ...real, setTimeout: vi.fn(real.setTimeout) };
});

// Risk: a command that Home cannot take now is lost, or its refusal does not reach the agent.
test('a command is saved without a question to Home, and the agent reads a refusal of Home', async () => {
  const child = {
    reference: { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'conversation' },
    active_turn: null,
    owner: { kind: 'ticket', id: 't_one' },
  } as unknown as MachineRunningChild;
  const read = vi.fn();
  const add = vi.fn(async (..._arguments: unknown[]) => ({}));
  const wait_confirmed = vi.fn<GatewayOutbox['wait_confirmed']>();
  const send = (client: GatewayOptions['client']) =>
    new AgentGateway({
      connections: NEAR_DOOR,
      runner: {
        authenticate: () => child,
        admission_stopped: false,
        source_work: (async (_reference, work) =>
          work()) as GatewayOptions['runner']['source_work'],
      } as unknown as GatewayOptions['runner'],
      outbox: { add, wait_confirmed, lookup: () => null } as unknown as GatewayOutbox,
      presence: {} as GatewayOptions['presence'],
      client,
      request_exit() {},
      async settle_catalogs() {},
      on_failure: (error) => {
        throw error;
      },
    }).handle({
      request_id: 'command',
      operation: 'write',
      child_id: 'child',
      capability: 'capability',
      payload: {
        operation: 'cli.request',
        arguments: { method: 'POST', path: '/api/managers/m_one/settle', body: {} },
      },
    });
  wait_confirmed.mockResolvedValueOnce(null);
  expect(await send(null)).toMatchObject({
    error: null,
    unconfirmed: { submission_id: 'command', publication: 'queued' },
  });
  expect(add).toHaveBeenCalledTimes(1);
  const error = { code: 'validation', message: 'Update Home', detail: {} };
  wait_confirmed.mockResolvedValueOnce({
    submission_id: 'command',
    sender_id: 'sender',
    disposition: 'refused',
    accepted_at_vps_ms: 1,
    result: { error },
  });
  expect((await send({ read })).error).toEqual(error);
  expect(read).not.toHaveBeenCalled();
});

// Risk: a locally refused read, such as an oversize reply, reached the CLI as a bare class name,
// not its own message.
test('a refused read keeps its own message', async () => {
  const child = {
    reference: { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'conversation' },
    active_turn: null,
    owner: { kind: 'ticket', id: 't_one' },
  } as unknown as MachineRunningChild;
  const read = vi
    .fn()
    .mockRejectedValue(new ExecutorValidationError('executor response exceeds its size bound'));
  const gateway = new AgentGateway({
    connections: NEAR_DOOR,
    runner: {
      authenticate: () => child,
      admission_stopped: false,
    } as unknown as GatewayOptions['runner'],
    outbox: {} as unknown as GatewayOutbox,
    presence: {} as GatewayOptions['presence'],
    client: { read },
    request_exit() {},
    async settle_catalogs() {},
    on_failure: (error) => {
      throw error;
    },
  });
  expect(
    await gateway.handle({
      request_id: 'read',
      operation: 'read',
      child_id: 'child',
      capability: 'capability',
      payload: { path: '/api/tickets' },
    }),
  ).toMatchObject({
    result: null,
    error: { code: 'validation', message: 'executor response exceeds its size bound' },
  });
  expect(read).toHaveBeenCalledTimes(1);
});
// Risk: a running command holds a capability for this gateway. Without its own check it reaches
// authentication as if it were an agent, and an agent could ask for a credential value. No other
// case gives the gateway a command identity. The command's own key read is proven with a real
// process in `command_runs/machine.test.ts`.
test('a command run reads its credentials and uses services as itself, and an agent cannot read a key', async () => {
  const authenticate = vi.fn(() => ({ reference: {} })),
    read = vi.fn(),
    service_call = vi.fn(async () => ({ accounts: [] }));
  const gateway = new AgentGateway({
    connections: NEAR_DOOR,
    runner: {
      authenticate,
      admission_stopped: false,
      command_runs: {
        identify: (child_id: string | null, capability: string | null) =>
          child_id === 'command-run-a_one' && capability === 'run-secret'
            ? { ticket_id: 't_one', attempt_id: 'a_one' }
            : null,
        remember: vi.fn(),
      },
    } as unknown as GatewayOptions['runner'],
    outbox: {} as unknown as GatewayOutbox,
    presence: {} as GatewayOptions['presence'],
    client: { read, service_call },
    request_exit() {},
    async settle_catalogs() {},
    on_failure: (error) => {
      throw error;
    },
  });
  const command = await gateway.handle({
    request_id: 'command',
    operation: 'read',
    child_id: 'command-run-a_one',
    capability: 'run-secret',
    payload: { path: '/api/tickets' },
  });
  expect(command.result).toEqual({ accounts: [] });
  expect(service_call).toHaveBeenLastCalledWith(
    {
      child: null,
      command_run: { ticket_id: 't_one', attempt_id: 'a_one' },
      path: '/api/tickets',
      body: null,
    },
    expect.anything(),
  );
  const as_run = { child: null, command_run: { ticket_id: 't_one', attempt_id: 'a_one' } };
  for (const [operation, payload, sent] of [
    [
      'read',
      { path: '/api/connections/accounts/a/tools', params: { tool: 'x y', gone: null } },
      { path: '/api/connections/accounts/a/tools?tool=x+y', body: null },
    ],
    [
      'write',
      {
        operation: 'service.call',
        arguments: { path: '/api/connections/run', body: { account: 'a', input: {} } },
      },
      { path: '/api/connections/run', body: { account: 'a', input: {} } },
    ],
  ] as const) {
    const answer = await gateway.handle({
      request_id: 'service',
      operation,
      child_id: 'command-run-a_one',
      capability: 'run-secret',
      payload,
    });
    expect(answer.result).toEqual({ accounts: [] });
    expect(service_call).toHaveBeenLastCalledWith({ ...as_run, ...sent }, expect.anything());
  }
  const agent = await gateway.handle({
    request_id: 'agent',
    operation: 'read',
    child_id: 'agent-child',
    capability: 'agent-secret',
    payload: { path: '/api/command-runs/credential', params: { name: 'reviewer_api' } },
  });
  expect(agent.error).toMatchObject({
    code: 'validation',
    message: 'Only a running command can read a credential value. Agents use credential names.',
  });
  expect(authenticate).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
// Risk: reads fail immediately during a server pause.
test('reads wait through a temporary server failure, and a write keeps its uncertain result', async () => {
  const child = {
    reference: { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'conversation' },
    active_turn: null,
    owner: { kind: 'ticket', id: 't_one' },
  } as unknown as MachineRunningChild;
  const receipt = {
    submission_id: 'write',
    sender_id: 'sender',
    disposition: 'accepted',
    accepted_at_vps_ms: 1,
    result: { applied: true },
  };
  const add = vi.fn(async (..._arguments: unknown[]) => ({}));
  const wait_confirmed = vi.fn<GatewayOutbox['wait_confirmed']>(
    async () => receipt as AcceptanceReceipt,
  );
  const read = vi.fn();
  const lookup = vi.fn((): unknown => null);
  const gateway = new AgentGateway({
    connections: NEAR_DOOR,
    runner: {
      authenticate: () => child,
      admission_stopped: false,
      source_work: (async (_reference, work) => work()) as GatewayOptions['runner']['source_work'],
    } as unknown as GatewayOptions['runner'],
    outbox: { add, wait_confirmed, lookup } as unknown as GatewayOutbox,
    presence: {} as GatewayOptions['presence'],
    client: { read },
    request_exit() {},
    async settle_catalogs() {},
    on_failure: (error) => {
      throw error;
    },
  });
  const request = (operation: 'read' | 'write', payload: JsonObject): IpcRequest => ({
    request_id: operation,
    operation,
    child_id: 'child',
    capability: 'capability',
    payload,
  });
  vi.mocked(retry_wait).mockResolvedValueOnce(undefined);
  read
    .mockRejectedValueOnce(Object.assign(new Error('server down'), { code: 'ECONNREFUSED' }))
    .mockResolvedValueOnce({ answer: true });
  expect(await gateway.handle(request('read', { path: '/api/probe' }))).toMatchObject({
    result: { answer: true },
    error: null,
  });
  expect(read).toHaveBeenCalledTimes(2);
  read.mockReset();
  vi.mocked(retry_wait).mockResolvedValueOnce(undefined);
  read
    .mockRejectedValueOnce(new ExecutorHttpError(503, 'retry_later'))
    .mockResolvedValueOnce({ answer: true });
  expect(await gateway.handle(request('read', { path: '/api/probe' }))).toMatchObject({
    result: { answer: true },
  });
  expect(read).toHaveBeenCalledTimes(2);
  expect(
    await gateway.handle(
      request('write', {
        operation: 'cli.request',
        arguments: { method: 'POST', path: '/api/probe', body: {} },
      }),
    ),
  ).toMatchObject({ result: { applied: true }, error: null });
  expect(read).toHaveBeenCalledTimes(2);
  expect(add).toHaveBeenCalledTimes(1);
  expect(add.mock.calls[0]?.[1]).toBe('write');
  // The five-minute pause has two extra minutes for backoff and a healthy response.
  expect(wait_confirmed.mock.calls[0]?.[1]).toBeGreaterThan(417);
  expect(wait_confirmed.mock.calls[0]?.[1]).toBeLessThanOrEqual(420);
  read.mockReset();
  read.mockRejectedValue(
    Object.assign(new Error('closed mid-response'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }),
  );
  const [seconds, nanoseconds] = process.hrtime();
  const expires = seconds + nanoseconds / 1_000_000_000 + 0.02;
  expect(
    await gateway.handle({
      ...request('read', { path: '/api/probe' }),
      response_deadline: expires,
    }),
  ).toMatchObject({ result: null, error: { code: 'connection' } });
  expect(read).toHaveBeenCalled();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    wait_confirmed.mockImplementationOnce(
      (_submission, seconds) =>
        new Promise((resolve) => setTimeout(() => resolve(null), seconds * 1000)),
    );
    let boundary_response: IpcResponse | undefined;
    const expiring = gateway
      .handle({
        ...request('write', {
          operation: 'cli.request',
          arguments: { method: 'POST', path: '/api/probe', body: {} },
        }),
        request_id: 'boundary',
      })
      .then((response) => {
        boundary_response = response;
      });
    await vi.advanceTimersByTimeAsync(419_000);
    expect(boundary_response).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    await expiring;
    expect(boundary_response).toMatchObject({
      unconfirmed: { submission_id: 'boundary', publication: 'queued' },
    });
  } finally {
    vi.useRealTimers();
  }
  // A forced stop can leave an uncertain durable receipt. Neither the initial waiter
  // nor a later inspection can translate it into a refusal or repeat its effect.
  const uncertain_results: JsonObject[] = [
    { error: { code: 'uncertain', message: 'Outcome unknown' } },
    { fate: 'uncertain' },
  ];
  for (const result of uncertain_results) {
    const uncertain: AcceptanceReceipt = {
      ...receipt,
      submission_id: 'original-write',
      disposition: 'uncertain',
      result,
    };
    wait_confirmed.mockResolvedValueOnce(uncertain);
    const response = await gateway.handle({
      ...request('write', {
        operation: 'cli.request',
        arguments: { method: 'POST', path: '/api/probe', body: {} },
      }),
      request_id: 'original-write',
    });
    expect(response).toMatchObject({
      result: null,
      error: null,
      receipt: 'uncertain',
      unconfirmed: { submission_id: 'original-write', acceptance: 'unconfirmed' },
    });
    lookup.mockReturnValue({
      envelope: {
        kind: 'cli_write',
        conversation_id: child.reference.conversation_id,
        payload: {
          child: child.reference,
          operation: 'cli.request',
          arguments: { method: 'POST', path: '/api/probe', body: {} },
          turn: null,
        },
      },
      receipt: uncertain,
    });
    const published = add.mock.calls.length;
    const inspected = await gateway.handle({
      ...request('read', { submission_id: 'original-write' }),
      operation: 'retry',
      request_id: 'inspection',
    });
    expect(inspected).toMatchObject({
      request_id: 'inspection',
      unconfirmed: { submission_id: 'original-write', acceptance: 'unconfirmed' },
    });
    expect(add).toHaveBeenCalledTimes(published);
    for (const as_json of [false, true]) {
      let failure: unknown;
      try {
        executor_response(
          {
            command: new CliCommand(['executor', 'retry'], 'Inspect a write'),
            values: { as_json },
            environment: {},
            stdin: async () => Buffer.alloc(0),
          },
          inspected,
        );
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(CliFailure);
      const output = (failure as CliFailure).result;
      expect(output.exit_code).toBe(3);
      expect(output.stderr).toBe('');
      if (as_json)
        expect(JSON.parse(output.stdout)).toMatchObject({
          submission_id: 'original-write',
          acceptance: 'unconfirmed',
        });
      else expect(output.stdout).toContain('Do not repeat the original write.');
    }
  }
});

// Risk: a caller that stopped before it read an answer repeats its write after a restart of the
// machine code, and the Ticket gets the message or the proposal two times.
test('a kept write answers again after a restart, until its caller has the answer', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kept-write-')));
  const until = () => ({ deadline: performance.now() / 1000 + 10 });
  const open = () =>
    OutboxStore.open(
      join(root, 'spool'),
      { monotonic: () => performance.now() / 1000, now_ns: () => BigInt(Date.now()) * 1_000_000n },
      until(),
      (error) => {
        throw error;
      },
    );
  const send = (message: string, upload: string) => {
    const [operation, given] = cli_mutation('POST', '/api/messages/send', {
      ...{ target: { kind: 'owner', id: 'owner' }, message },
      attachment_upload_ids: [upload],
    });
    return { operation, arguments: given, keep_answer: true };
  };
  let store = await open();
  try {
    const run = (child_id: string, conversation_id: string, request: Partial<IpcRequest>) => {
      const outbox = new GatewayOutbox(store);
      const reference = { executor_incarnation: 'inc', child_id, conversation_id };
      const answer = new AgentGateway({
        connections: NEAR_DOOR,
        runner: {
          authenticate: () => ({
            reference,
            active_turn: null,
            owner: { kind: 'ticket', id: 't_one' },
          }),
          admission_stopped: false,
          source_work: (_reference: unknown, work: () => unknown) => work(),
        } as unknown as GatewayOptions['runner'],
        outbox,
        presence: {} as GatewayOptions['presence'],
        client: null,
        request_exit() {},
        async settle_catalogs() {},
        on_failure: (error) => {
          throw error;
        },
      }).handle({
        request_id: 'write-7-1',
        operation: 'write',
        child_id,
        capability: 'capability',
        payload: send('The count is 4.', 'upload-1'),
        ...request,
      });
      return { answer, outbox };
    };
    const forget = {
      request_id: 'forget',
      operation: 'forget_answer' as const,
      payload: { submission_id: 'write-7-1' },
    };
    const retry = { ...forget, request_id: 'retry', operation: 'retry' as const };
    const first = run('child_1', 'chat', {});
    await vi.waitFor(() => expect(store.pending_count()).toBe(1));
    expect((await run('child_1', 'chat', forget).answer).error?.code).toBe('validation');
    const receipt: AcceptanceReceipt = {
      submission_id: 'write-7-1',
      sender_id: store.sender_id,
      disposition: 'accepted',
      accepted_at_vps_ms: 1,
      result: { fate: 'accepted' },
    };
    await store.acknowledge(
      'write-7-1',
      store.sender_id,
      Buffer.from(encode_bounded(receipt, 'AcceptanceReceipt')),
      () => first.outbox.notify_confirmed(receipt),
    );
    const answered = await first.answer;
    expect(answered.result).toEqual({ fate: 'accepted' });

    await store.stop(until());
    store = await open();
    const again = { payload: send('The count is 4.', 'upload-2') };
    expect(await run('child_2', 'chat', again).answer).toEqual(answered);
    expect((await run('child_2', 'chat', retry).answer).result).toEqual(answered.result);
    expect(store.pending_count()).toBe(0);
    for (const request of [{}, retry, { payload: { ...send('Mine.', 'x'), keep_answer: false } }])
      expect((await run('child_3', 'other_chat', request).answer).error?.code).toBe(
        'agent_forbidden',
      );
    const other = { payload: send('The count is 5.', 'upload-1') };
    expect((await run('child_2', 'chat', other).answer).error?.code).toBe('validation');
    expect((await run('child_2', 'chat', forget).answer).error).toBeNull();
    expect(store.lookup('write-7-1')).toBeNull();
  } finally {
    await store.stop(until());
    rmSync(root, { recursive: true, force: true });
  }
});
