import { ACCOUNT_NOT_SIGNED_IN } from '../../ticket_workspaces/start_failures.ts';
import { resource_epoch } from '../../resource_versions/epoch.ts';
import { BackendPickerResources, backend_resource_key, picker_cards } from './resource_versions.ts';
import { decode_machine_update } from './machine.ts';
import { decode_machine_usage } from '../backend_usage/machine.ts';
import { offered_cards } from '../../cloud/offered_cards.ts';
import { read_machine } from '../../machines/data.ts';
import type { BackendRequest } from '../../executor/wire.generated.ts';
import { empty_machine_snapshot } from '../../executor/catalog_relay.ts';
/** Backend HTTP transport depends on Regular Staff interfaces, never provider modules. */
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { HttpError } from '../../core/http/errors.ts';
import { JsonNumber } from '../../core/http/numeric_json.ts';
import { PlannerError } from '../../core/contracts.ts';
import { dictionaryBody, scalarQueries } from '../../list_reads/http.ts';
import { read_ticket } from '../../tickets/data/index.ts';
import { home_machine_id } from '../../machines/home.ts';
import { Fields, body_fields, object } from '../http/intake.ts';
import type { ConversationHttpWriteScope } from '../http/writes.ts';
import {
  MACHINE_UNAVAILABLE_DETAIL,
  type BackendUsageAccount,
  type BackendUsageResult,
} from '../backend_usage/contracts.ts';
import { account_for_start, accounts_on_machine } from '../../agent_accounts/index.ts';
import { backend_card_state, usage_covers_backend } from '../backend_state.ts';
import type {
  AccountSnapshotSource,
  BackendHttpRuntime,
  BackendSnapshot,
  BackendUpdateResult,
} from './contracts.ts';
import { is_shutdown_business_cancellation } from '../shutdown.ts';
import type { DriverSignInController, SignInSession } from '../../drivers/core/sign_in.ts';
import {
  SignInReturnUrlRefused,
  SignInUnavailable,
  UnknownSignInSession,
} from '../../drivers/core/sign_in.ts';
import { snapshot_json, sign_in_json } from './presentation.ts';
import type { CardFacts } from './presentation.ts';
import { BACKEND_READ_ANSWER_LIMIT_SECONDS, MODEL_LIST_WAIT_SECONDS } from './configuration.ts';
/** A page makes a random UUID for each install that a person asks for. */
const INSTALL_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function card_facts(runtime: BackendHttpRuntime, key: string, home = true): CardFacts {
  return {
    driver: runtime.driver_of(key),
    can_sign_in: home && runtime.sign_in(key) !== null,
    reports_allowance_usage: home && runtime.reports_allowance_usage(key),
  };
}
function home_card(runtime: BackendHttpRuntime, snapshot: BackendSnapshot) {
  return snapshot_json(
    snapshot,
    runtime.backend_state,
    card_facts(runtime, snapshot.backend_key),
    undefined,
    snapshot.backend_key,
  );
}
/**
 * The account the refreshed card names, kept with the observation read alongside it. The card's
 * detail is a plan line only for a confirmed sign-in. Otherwise it is a warning, not a plan.
 */
function usage_account(
  snapshots: readonly BackendSnapshot[],
  backend_key: BackendInstanceId,
): BackendUsageAccount {
  const identity = snapshots.find((snapshot) => snapshot.backend_key === backend_key)?.identity;
  return {
    account_label: identity?.account_label ?? null,
    account_detail: identity?.status === 'authenticated' ? identity.detail : null,
  };
}
export function selected_machine(
  runtime: Pick<BackendHttpRuntime, 'database'>,
  raw: unknown,
): string {
  const query = scalarQueries(object(raw) ? raw : {});
  const { machine_id } = query;
  if (machine_id === undefined) return runtime.database.read(home_machine_id);
  if (typeof machine_id !== 'string' || !machine_id.trim())
    throw new HttpError(422, 'machine_id must be text');
  runtime.database.read((sql) => read_machine(sql, machine_id));
  return machine_id;
}
/** Asks a machine again for each added account, and never fails: a card that it cannot read stays. */
async function reread_added_accounts(
  runtime: BackendHttpRuntime,
  machine_id: string,
  backend_ids: readonly BackendInstanceId[],
  then: (snapshot: BackendSnapshot, account_id: string) => Promise<unknown> = async () => {},
  after_change = false,
): Promise<void> {
  const source = runtime.machine_catalog(machine_id);
  if (runtime.machine_backends === undefined || source === null) return;
  const added = runtime.database.read((sql) =>
    backend_ids.flatMap((backend_key) =>
      accounts_on_machine(sql, machine_id, backend_key)
        .filter((account_id) => account_id !== backend_key)
        .map((account_id) => ({ backend_key, account_id })),
    ),
  );
  await Promise.all(
    added.map(async ({ backend_key, account_id }) => {
      try {
        const options = { refresh: true, account_id, after_change };
        await then(await source.snapshot(backend_key, options), account_id);
      } catch (error) {
        if (!is_shutdown_business_cancellation(error))
          console.warn(`Could not read the ${backend_key} account ${account_id} again`, error);
      }
    }),
  );
}
/** Waits for work that goes on by itself when the time ends. */
async function wait_until(work: Promise<void>, ended: AbortSignal): Promise<void> {
  if (ended.aborted) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  ended.addEventListener('abort', () => resolve(), { once: true });
  await Promise.race([work, promise]);
}
/**
 * Every card for one app read. When the read's time ends, a backend that is not ready answers with
 * its last saved card, or with an empty one that says so. It never hides the other backends.
 */
async function cards_in_time(
  runtime: BackendHttpRuntime,
  source: AccountSnapshotSource,
  refresh: boolean,
  time: { readonly ended: AbortSignal; readonly signal: AbortSignal },
  advisory = false,
): Promise<BackendSnapshot[]> {
  // Only the HTTP observer leaves. The relay owns the machine request until it settles.
  const wait =
    'reading' in source ? AbortSignal.timeout(MODEL_LIST_WAIT_SECONDS * 1000) : time.ended;
  const signal = AbortSignal.any([time.signal, wait]);
  return Promise.all(
    runtime.backend_ids.map(async (key) => {
      try {
        return await source.snapshot(key, {
          refresh,
          account_id: key,
          ...(advisory ? { discover_update_advisory: true } : {}),
          signal,
        });
      } catch (error) {
        if (!time.ended.aborted && !wait.aborted) throw error;
        return (
          source.retained(key, key) ??
          empty_machine_snapshot(key, 'The machine did not answer in time.')
        );
      }
    }),
  );
}
async function machine_cards(
  runtime: BackendHttpRuntime,
  machine_id: string,
  snapshots: readonly BackendSnapshot[],
  signal?: AbortSignal,
  force = false,
  time_ended?: AbortSignal,
) {
  if (runtime.machine_backends === undefined)
    return snapshots.map((snapshot) => home_card(runtime, snapshot));
  const controls = runtime.machine_backends?.(machine_id);
  const cards = await Promise.all(
    snapshots.map(async (snapshot) => {
      let update: BackendUpdateResult | undefined;
      // Null: the machine knows of none. Undefined: nobody asked it.
      let install_failure: string | null | undefined;
      let capabilities = runtime.backend_state?.read_machine_capabilities(
        machine_id,
        snapshot.backend_key,
      ) ?? { can_sign_in: false, reports_allowance_usage: false };
      const source = runtime.backend_state?.capability_source(machine_id, snapshot.backend_key);
      if (
        controls?.available &&
        (force ||
          runtime.backend_state === null ||
          !runtime.backend_state.capabilities_current(machine_id, snapshot.backend_key, source!))
      ) {
        const value = await controls
          .request({ backend_key: snapshot.backend_key, operation: 'capabilities' }, { signal })
          .catch((error: unknown) => {
            // The models are here. The saved capabilities stand when the read's time ends.
            if (time_ended?.aborted) return null;
            throw error;
          });
        if (value !== null) {
          if (value.update) update = decode_machine_update(value.update);
          install_failure =
            typeof value.install_failure === 'string' ? value.install_failure : null;
          capabilities = capabilities_of(value);
          const kept = runtime.backend_state?.keep_machine_capabilities(
            machine_id,
            snapshot.backend_key,
            capabilities,
            source,
          );
          if (kept === false)
            throw new HttpError(409, 'The selected machine changed. Read its models again.');
        }
      }
      const installable =
        controls?.available === true &&
        runtime.driver_of(snapshot.backend_key)?.manifest.account_install !== undefined;
      return (state: ReturnType<typeof backend_card_state> | null) => ({
        ...(update ? { pending_update: update } : {}),
        ...snapshot_json(
          snapshot,
          state,
          {
            driver: runtime.driver_of(snapshot.backend_key),
            ...capabilities,
            can_install: installable && controls?.installs === true,
            install_note:
              installable && controls?.installs !== true
                ? 'Update Regular Staff on this machine, then you can install it from here.'
                : undefined,
            install_failure: installable ? install_failure : undefined,
          },
          machine_id,
          snapshot.backend_key,
        ),
      });
    }),
  );
  return runtime.database.read((sql) => {
    const { backend_state } = runtime;
    const state = backend_state && backend_card_state(sql, backend_state.usage_refresh.view());
    return cards.map((card) => card(state));
  });
}
async function remote_action(
  runtime: BackendHttpRuntime,
  machine_id: string,
  request: BackendRequest,
  signal?: AbortSignal,
) {
  const controls = runtime.machine_backends?.(machine_id);
  if (!controls) throw new HttpError(503, 'The selected machine is unavailable.');
  const result = await controls.request(request, { signal });
  await refresh_changed_provider(runtime, machine_id, request, result, signal);
  return result;
}
/** The account that a sign-in names. Absent: the first one. */
function selected_account(
  runtime: BackendHttpRuntime,
  raw: unknown,
  machine_id: string,
  program: BackendInstanceId,
): Pick<BackendRequest, 'account_id'> {
  const { account_id } = scalarQueries(object(raw) ? raw : {});
  if (account_id === undefined) return {};
  if (typeof account_id !== 'string') throw new HttpError(422, 'account_id must be text');
  const answer = runtime.database.read((sql) =>
    account_for_start(sql, { program, account_id, machine_id }),
  );
  if ('refusal' in answer) throw new HttpError(409, answer.refusal);
  return account_id === program ? {} : answer;
}
const capabilities_of = (value: Record<string, unknown>) => ({
  can_sign_in: value.can_sign_in === true,
  reports_allowance_usage: value.reports_allowance_usage === true,
});
/** Asks a machine what a program can do there. The card is first, because it says if Usage covers it. */
export async function learn_capabilities(
  runtime: BackendHttpRuntime,
  machine_id: string,
  backend_key: BackendInstanceId,
): Promise<void> {
  await runtime.machine_catalog(machine_id)?.snapshot(backend_key, { account_id: backend_key });
  const source = runtime.backend_state?.capability_source(machine_id, backend_key);
  const value = await runtime
    .machine_backends?.(machine_id)
    ?.request({ backend_key, operation: 'capabilities' });
  if (value)
    runtime.backend_state?.keep_machine_capabilities(
      machine_id,
      backend_key,
      capabilities_of(value),
      source,
    );
}
/** A machine that cannot answer for one backend fails that backend's refresh, not the request. */
async function machine_usage_refresh(
  runtime: BackendHttpRuntime,
  machine_id: string,
  backend_key: BackendInstanceId,
  account_id: string,
  signal?: AbortSignal,
): Promise<BackendUsageResult> {
  try {
    const value = await remote_action(
      runtime,
      machine_id,
      {
        backend_key,
        operation: 'refresh_usage',
        ...(account_id === backend_key ? {} : { account_id }),
      },
      signal,
    );
    return decode_machine_usage(backend_key, value);
  } catch (error) {
    signal?.throwIfAborted();
    console.error(
      `machine usage refresh failed machine=${machine_id} backend=${backend_key}`,
      error,
    );
    return {
      backend_key,
      outcome:
        error instanceof HttpError && error.message === ACCOUNT_NOT_SIGNED_IN
          ? 'unauthenticated'
          : 'failed',
      detail:
        error instanceof HttpError
          ? error.message
          : "This backend's usage could not be refreshed. Try again.",
      observed_at: null,
      windows: [],
    };
  }
}
/**
 * Refresh one backend on one machine: its card, which names the account, then its allowance.
 * The result is kept, a failure included. An unavailable machine is not asked: it keeps its
 * figures, and the failure says that it was unavailable.
 */
export async function refresh_backend_usage(
  runtime: BackendHttpRuntime,
  machine_id: string,
  backend_key: BackendInstanceId,
  account_id: string,
  signal?: AbortSignal,
): Promise<{ result: BackendUsageResult; snapshot: BackendSnapshot | null }> {
  if (runtime.machine_backends === undefined) {
    const controller = new AbortController();
    const both = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]);
    const usage = runtime.backend_usage.refresh(backend_key, { signal: both });
    let snapshot: BackendSnapshot, result: BackendUsageResult;
    try {
      await Promise.resolve();
      snapshot = await runtime.backend_snapshots.snapshot(backend_key, {
        refresh: true,
        signal: both,
      });
      result = await usage;
    } finally {
      controller.abort();
      await usage.catch(() => {});
    }
    runtime.backend_state?.keep_usage_result(
      result,
      undefined,
      account_id,
      usage_account([snapshot], backend_key),
    );
    return { result, snapshot };
  }
  const source = runtime.machine_catalog(machine_id);
  if (source === null || runtime.machine_backends(machine_id)?.available !== true) {
    const result = keep_machine_unavailable(runtime, machine_id, backend_key, account_id);
    const snapshot =
      source === null
        ? null
        : await source.snapshot(backend_key, { refresh: true, account_id, signal });
    return { result, snapshot };
  }
  const snapshot = await source.snapshot(backend_key, { refresh: true, account_id, signal });
  return {
    result: await refresh_machine_allowance(runtime, machine_id, snapshot, account_id, signal),
    snapshot,
  };
}
function keep_machine_unavailable(
  runtime: BackendHttpRuntime,
  machine_id: string,
  backend_key: BackendInstanceId,
  account_id: string,
): BackendUsageResult {
  const result: BackendUsageResult = {
    backend_key,
    outcome: 'unavailable',
    detail: MACHINE_UNAVAILABLE_DETAIL,
    observed_at: null,
    windows: [],
  };
  runtime.backend_state?.keep_usage_result(result, machine_id, account_id);
  return result;
}
/** Ask an available machine for the allowance of the account that its fresh card names. */
async function refresh_machine_allowance(
  runtime: BackendHttpRuntime,
  machine_id: string,
  snapshot: BackendSnapshot,
  account_id: string,
  signal?: AbortSignal,
): Promise<BackendUsageResult> {
  const { backend_key } = snapshot;
  const result = await machine_usage_refresh(runtime, machine_id, backend_key, account_id, signal);
  // A card this refresh could not read names the old account, not the figures' one.
  const card_failed =
    runtime.backend_state?.read_card(backend_key, machine_id, account_id).refresh_failure != null;
  runtime.backend_state?.keep_usage_result(
    result,
    machine_id,
    account_id,
    card_failed
      ? { account_label: null, account_detail: null }
      : usage_account([snapshot], backend_key),
  );
  return result;
}
/**
 * Refresh every card of one machine, then the allowance of each backend that Usage covers. The
 * cards come first: they save what each backend reports and whether it is signed in. The results are
 * those of the first accounts, because an app that asks for this knows no others.
 */
async function refresh_machine_backends(
  runtime: BackendHttpRuntime,
  machine_id: string,
  signal?: AbortSignal,
) {
  const source = runtime.machine_catalog(machine_id);
  if (source === null) throw new HttpError(503, 'The selected machine is unavailable.');
  const snapshots = await Promise.all(
    runtime.backend_ids.map((key) =>
      source.snapshot(key, { refresh: true, account_id: key, signal }),
    ),
  );
  const cards = await machine_cards(runtime, machine_id, snapshots, signal, true);
  const available = runtime.machine_backends?.(machine_id)?.available === true;
  const covers = ({ backend_key }: BackendSnapshot, account_id: string) =>
    runtime.database.read((sql) => usage_covers_backend(sql, machine_id, backend_key, account_id));
  const refresh_usage = async (
    snapshot: BackendSnapshot,
    account_id: string,
    stop?: AbortSignal,
  ) =>
    available
      ? refresh_machine_allowance(runtime, machine_id, snapshot, account_id, stop)
      : keep_machine_unavailable(runtime, machine_id, snapshot.backend_key, account_id);
  const covered = snapshots.filter((snapshot) => covers(snapshot, snapshot.backend_key));
  const added = reread_added_accounts(
    runtime,
    machine_id,
    runtime.backend_ids,
    async (snapshot, account_id) => {
      if (covers(snapshot, account_id)) await refresh_usage(snapshot, account_id);
    },
  );
  const added_ended = AbortSignal.timeout(BACKEND_READ_ANSWER_LIMIT_SECONDS * 1000);
  const results = await Promise.all(
    covered.map((snapshot) => refresh_usage(snapshot, snapshot.backend_key, signal)),
  );
  await wait_until(added, added_ended);
  // The first cards hold any waiting update. These hold the new figures.
  const refreshed = await machine_cards(runtime, machine_id, snapshots, signal);
  return { backends: cards.map((card, index) => ({ ...card, ...refreshed[index] })), results };
}
async function refresh_changed_provider(
  runtime: BackendHttpRuntime,
  machine_id: string,
  request: Pick<BackendRequest, 'backend_key' | 'account_id' | 'operation'>,
  result: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<void> {
  if (result.outcome === 'queued') return;
  const session = result.sign_in;
  const confirmed = object(session) && session.state === 'confirmed';
  const program_changed = ['update_backend', 'install_backend'].includes(request.operation);
  if (confirmed || program_changed || request.operation === 'sign_out') {
    const backend_key = request.backend_key as BackendInstanceId;
    await runtime.machine_catalog(machine_id)?.snapshot(backend_key, {
      refresh: true,
      after_change: true,
      account_id: request.account_id ?? backend_key,
      ...(request.operation === 'sign_out' ? { signed_out: true } : {}),
      signal,
    });
    if (program_changed)
      void reread_added_accounts(runtime, machine_id, [backend_key], undefined, true);
  }
}

function backend(runtime: BackendHttpRuntime, raw: unknown): BackendInstanceId {
  const fields = new Fields(raw, ['path']);
  const result = fields.choice('backend_key', runtime.backend_ids);
  fields.finish();
  return result as BackendInstanceId;
}
function boolean(value: unknown, location: string[]): boolean {
  const numeric = value instanceof JsonNumber ? value.value : value;
  if (typeof numeric === 'boolean') return numeric;
  if (numeric === 1 || numeric === 0) return numeric === 1;
  if (typeof numeric === 'string') {
    const lower = numeric.toLowerCase();
    if (['true', 't', '1', 'on', 'yes', 'y'].includes(lower)) return true;
    if (['false', 'f', '0', 'off', 'no', 'n'].includes(lower)) return false;
  }
  const parsing = typeof numeric === 'number' || typeof numeric === 'string';
  throw new HttpError(422, [
    {
      type: parsing ? 'bool_parsing' : 'bool_type',
      loc: location,
      msg: parsing
        ? 'Input should be a valid boolean, unable to interpret input'
        : 'Input should be a valid boolean',
      input: value,
    },
  ]);
}
function refresh(raw: unknown): boolean {
  const values = scalarQueries(object(raw) ? raw : {});
  return values.refresh === undefined ? false : boolean(values.refresh, ['query', 'refresh']);
}
function sign_in_service(
  runtime: BackendHttpRuntime,
  raw: unknown,
  member?: 'submit_return_url' | 'sign_out',
): DriverSignInController {
  const key = backend(runtime, raw);
  const service = runtime.sign_in(key);
  if (service === null || (member !== undefined && service[member] === undefined))
    throw new HttpError(404, `${key} cannot be signed in from Regular Staff`);
  return service;
}
async function in_force(operation: () => Promise<SignInSession>): Promise<SignInSession> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof UnknownSignInSession)
      throw new HttpError(409, 'that sign-in is not the one in force any more');
    if (error instanceof SignInReturnUrlRefused) throw new HttpError(422, error.message);
    throw error;
  }
}
/** The page's own number for an install, which only the User can ask for. */
export function install_number(
  services: Pick<AreaServices, 'identity'>,
  request: FastifyRequest,
): string {
  const caller = services.identity(request).principal;
  if (caller.kind !== 'owner')
    throw new PlannerError('agent_forbidden', 'Only the User can install an agent', {
      principal_kind: caller.kind,
    });
  const { install_id, ...more } = object(request.body) ? request.body : {};
  const query = scalarQueries(object(request.query) ? request.query : {});
  if (
    typeof install_id !== 'string' ||
    !INSTALL_ID.test(install_id) ||
    Object.keys(more).length > 0 ||
    Object.keys(query).some((name) => name !== 'machine_id')
  )
    throw new HttpError(422, 'An install names an agent, a machine and its own number only.');
  return install_id;
}
export interface BackendRouteOptions {
  readonly available: boolean;
  readonly writes: ConversationHttpWriteScope;
}
export function createBackendRoutes(
  runtime: BackendHttpRuntime,
  options: BackendRouteOptions,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    // Runtime dependency resolution precedes body/query/path validation,
    // but malformed JSON is rejected by the transport before dependencies run.
    app.addHook('preValidation', async () => {
      if (!options.available) throw new HttpError(503, 'the conversation system is unavailable');
    });
    // Even catalog GETs can start external probes and mutate cached observations.
    // Own every handler through completion under the same shutdown seal.
    app.addHook('onRoute', (route) => {
      const handler = route.handler;
      route.handler = async function (request, reply) {
        return options.writes.run(() => handler.call(this, request, reply));
      };
    });
    const resources = new BackendPickerResources(runtime);
    const epoch = resource_epoch(app);
    function answer(
      request: FastifyRequest,
      selection: { machine_id: string } | { ticket_id: string },
      backends: Awaited<ReturnType<typeof machine_cards>>,
      expected_machine?: string,
    ) {
      const query = scalarQueries(object(request.query) ? request.query : {});
      if (query.versioned === undefined || !boolean(query.versioned, ['query', 'versioned']))
        return runtime.database.read((sql) => ({
          backends: picker_cards(
            runtime,
            sql,
            'machine_id' in selection ? selection.machine_id : expected_machine!,
            backends,
          ),
        }));
      const key = backend_resource_key(selection, runtime.database.read(home_machine_id));
      return runtime.database.read((sql) => {
        if (
          'ticket_id' in selection &&
          read_ticket(sql, selection.ticket_id).machine_id !== expected_machine
        )
          throw new HttpError(409, 'The Ticket moved to another machine. Read its models again.');
        const snapshot = resources.capture(sql, request, key)!;
        return { epoch, key, revision: snapshot.revision, body: snapshot.read() };
      });
    }
    const requests = new WeakMap<FastifyRequest, { signal: AbortSignal; release(): void }>();
    app.addHook('onRequest', async (request, reply) => {
      const controller = new AbortController();
      const abort = () => controller.abort(new Error('Backend request cancelled'));
      const closed = () => {
        if (!reply.raw.writableFinished) abort();
      };
      request.raw.once('aborted', abort);
      reply.raw.once('close', closed);
      requests.set(request, {
        signal: controller.signal,
        release() {
          request.raw.off('aborted', abort);
          reply.raw.off('close', closed);
        },
      });
    });
    app.addHook('onResponse', async (request) => requests.get(request)?.release());
    const signal_of = (request: FastifyRequest) => requests.get(request)!.signal;
    /** The time an app read has left, counted from the arrival of its request. */
    const answer_time = (request: FastifyRequest, reply: FastifyReply) => {
      const left = BACKEND_READ_ANSWER_LIMIT_SECONDS * 1000 - reply.elapsedTime;
      const ended = AbortSignal.timeout(Math.max(0, Math.floor(left)));
      return { ended, signal: AbortSignal.any([ended, signal_of(request)]) };
    };
    app.get('/backends', async (request, reply) => {
      const time = answer_time(request, reply);
      const machine_id = selected_machine(runtime, request.query);
      const source =
        runtime.machine_backends === undefined
          ? runtime.backend_snapshots
          : runtime.machine_catalog(machine_id);
      if (!source) throw new HttpError(503, 'The selected machine is unavailable.');
      const refresh_requested = refresh(request.query);
      const snapshots = await cards_in_time(
        runtime,
        source,
        refresh_requested,
        time,
        refresh_requested && !(object(request.query) && request.query.versioned),
      );
      const added = refresh_requested
        ? reread_added_accounts(runtime, machine_id, runtime.backend_ids)
        : Promise.resolve();
      const cards = await machine_cards(
        runtime,
        machine_id,
        snapshots,
        time.signal,
        refresh_requested,
        time.ended,
      );
      await wait_until(added, time.ended);
      return answer(request, { machine_id }, cards);
    });
    app.post('/backends', async (request, reply) => {
      const time = answer_time(request, reply);
      const refresh_requested = refresh(request.query);
      if (!dictionaryBody(request.body, reply)) return;
      const raw = request.body;
      if (
        Object.keys(raw).length !== 1 ||
        typeof raw.ticket_id !== 'string' ||
        !raw.ticket_id.trim()
      )
        throw new PlannerError('validation', 'ticket_id is required', {});
      const ticket = runtime.database.read((sql) => read_ticket(sql, raw.ticket_id as string));
      const source =
        runtime.machine_backends === undefined
          ? runtime.backend_snapshots
          : runtime.machine_catalog(ticket.machine_id);
      const offered =
        source === null ? await offered_cards(runtime.database, ticket.machine_id) : null;
      // A machine with no executor here (never paired, or its pairing withdrawn) is a state
      // of that machine, not a malformed request. It answers in the transport's `detail`
      // sentence, which the composer shows as written; the planner envelope it used to
      // answer with reached the person as a bare "The server answered 400."
      if (source === null && offered === null)
        throw new HttpError(
          409,
          'This machine is not connected to Regular Staff, so its models cannot be listed.',
        );
      const snapshots = offered ?? (await cards_in_time(runtime, source!, refresh_requested, time));
      const added = refresh_requested
        ? reread_added_accounts(runtime, ticket.machine_id, runtime.backend_ids)
        : Promise.resolve();
      const cards = await machine_cards(
        runtime,
        ticket.machine_id,
        snapshots,
        time.signal,
        refresh_requested,
        time.ended,
      );
      await wait_until(added, time.ended);
      return answer(request, { ticket_id: ticket.id }, cards, ticket.machine_id);
    });
    app.post('/backends/refresh', async (request) => {
      // The iPhone builds before the usage accounts read refresh each machine here.
      const machine_id = selected_machine(runtime, request.query);
      const signal = signal_of(request);
      const outcomes = (results: readonly BackendUsageResult[]) =>
        results.map(({ backend_key, outcome, detail }) => ({ backend_key, outcome, detail }));
      if (runtime.machine_backends !== undefined) {
        const { backends, results } = await refresh_machine_backends(runtime, machine_id, signal);
        return { backends, usage_outcomes: outcomes(results) };
      }
      const refreshed = await Promise.all(
        runtime.backend_ids.map((key) =>
          refresh_backend_usage(runtime, machine_id, key, key, signal),
        ),
      );
      return {
        backends: refreshed.flatMap(({ snapshot }) =>
          snapshot === null ? [] : [home_card(runtime, snapshot)],
        ),
        usage_outcomes: outcomes(refreshed.map(({ result }) => result)),
      };
    });
    app.put<{ Params: { backend_key: string; '*': string } }>(
      '/backends/:backend_key/models/*',
      async (request) => {
        const key = backend(runtime, request.params);
        const path = request.params['*'];
        if (!path.endsWith('/enablement')) throw new HttpError(404, 'Not Found');
        const model_id = path.slice(0, -'/enablement'.length);
        const fields = body_fields(request.body);
        if (!('enabled' in fields.body)) {
          fields.issue('missing', ['enabled'], 'Field required', fields.body);
          fields.finish();
        }
        const enabled = boolean(fields.body.enabled, ['body', 'enabled']);
        if (!model_id || model_id !== model_id.trim())
          throw new HttpError(422, 'model_id must be trimmed text');
        const machine_id = selected_machine(runtime, request.query);
        const source =
          runtime.machine_backends === undefined
            ? runtime.backend_snapshots
            : runtime.machine_catalog(machine_id);
        if (!source) throw new HttpError(503, 'The selected machine is unavailable.');
        const snapshot = await source.snapshot(key, {
          account_id: key,
          signal: signal_of(request),
        });
        if (runtime.backend_state === null)
          throw new HttpError(503, 'backend state is unavailable');
        const model = runtime.backend_state
          .models_of_account(snapshot, machine_id, key)
          .find((entry) => entry.model_id === model_id) ?? { model_id, resolved_model_id: null };
        runtime.backend_state.write_model_enablement(key, model, enabled);
        return { backend_key: key, model_id, enabled };
      },
    );
    app.post('/backends/:backend_key/update', async (request) => {
      const key = backend(runtime, request.params);
      const machine_id = selected_machine(runtime, request.query);
      if (runtime.machine_backends !== undefined)
        return decode_machine_update(
          await remote_action(
            runtime,
            machine_id,
            { backend_key: key, operation: 'update_backend', allow_queue: true },
            signal_of(request),
          ),
        );
      return runtime.backend_snapshots.update_backend(key, { signal: signal_of(request) });
    });
    // Installing runs a vendor's code in the machine account. The request names one agent of the
    // fixed list, one machine and the page's own number for the install, and nothing else. The
    // same request again asks how that install goes.
    app.post('/backends/:backend_key/install', async (request) => {
      const install_id = install_number(services, request);
      const key = backend(runtime, request.params);
      if (runtime.driver_of(key)?.manifest.account_install === undefined)
        throw new HttpError(404, `${key} cannot be installed from Regular Staff`);
      return decode_machine_update(
        await remote_action(
          runtime,
          selected_machine(runtime, request.query),
          { backend_key: key, operation: 'install_backend', update_id: install_id },
          signal_of(request),
        ),
      );
    });
    for (const method of ['GET', 'DELETE'] as const) {
      app.route({
        method,
        url: '/backends/:backend_key/update/:update_id',
        async handler(request) {
          const { backend_key, update_id } = request.params as {
            backend_key: string;
            update_id: string;
          };
          const key = backend(runtime, { backend_key });
          const machine_id = selected_machine(runtime, request.query);
          const signal = signal_of(request);
          // Only a peer that reported this exact queue entry accepts the new operation.
          const state = await remote_action(
            runtime,
            machine_id,
            { operation: 'capabilities', backend_key: key, update_id },
            signal,
          );
          if (!state.update) throw new HttpError(409, 'This update is no longer on the machine.');
          const current = decode_machine_update(state.update);
          if (method === 'GET' || current.outcome !== 'queued' || !current.workers) return current;
          return decode_machine_update(
            await remote_action(
              runtime,
              machine_id,
              { operation: 'cancel_update', backend_key: key, update_id },
              signal,
            ),
          );
        },
      });
    }
    const sign_in_target = (request: FastifyRequest, machine_id: string) => {
      const { backend_key: named } = request.params as { backend_key: string };
      const backend_key = backend(runtime, { backend_key: named });
      return { backend_key, ...selected_account(runtime, request.query, machine_id, backend_key) };
    };
    app.post('/backends/:backend_key/sign-in', async (request) => {
      const machine_id = selected_machine(runtime, request.query);
      if (runtime.machine_backends !== undefined)
        return remote_action(
          runtime,
          machine_id,
          { ...sign_in_target(request, machine_id), operation: 'sign_in_start' },
          signal_of(request),
        );
      const service = sign_in_service(runtime, request.params);
      try {
        return sign_in_json(await service.start());
      } catch (error) {
        if (error instanceof SignInUnavailable) throw new HttpError(503, error.message);
        throw error;
      }
    });
    app.get('/backends/:backend_key/sign-in', async (request) => {
      const machine_id = selected_machine(runtime, request.query);
      if (runtime.machine_backends !== undefined)
        return remote_action(
          runtime,
          machine_id,
          { ...sign_in_target(request, machine_id), operation: 'sign_in_read' },
          signal_of(request),
        );
      const pending = sign_in_service(runtime, request.params).read();
      return pending === null ? { sign_in: null } : sign_in_json(pending);
    });
    app.delete('/backends/:backend_key/sign-in', async (request) => {
      const machine_id = selected_machine(runtime, request.query);
      if (runtime.machine_backends !== undefined) {
        const key = backend(runtime, request.params);
        // An older machine can still delete a shared login file.
        if (runtime.driver_of(key)?.manifest.sign_out === undefined)
          throw new HttpError(404, `${key} cannot be signed out from Regular Staff`);
        return remote_action(
          runtime,
          machine_id,
          { ...sign_in_target(request, machine_id), operation: 'sign_out' },
          signal_of(request),
        );
      }
      try {
        await sign_in_service(runtime, request.params, 'sign_out').sign_out!();
      } catch (error) {
        if (error instanceof SignInUnavailable) throw new HttpError(503, error.message);
        throw error;
      }
      return { sign_in: null };
    });
    app.delete<{ Params: { backend_key: string; session_id: string } }>(
      '/backends/:backend_key/sign-in/:session_id',
      async (request) => {
        const machine_id = selected_machine(runtime, request.query);
        if (runtime.machine_backends !== undefined)
          return remote_action(
            runtime,
            machine_id,
            {
              ...sign_in_target(request, machine_id),
              operation: 'sign_in_cancel',
              session_id: request.params.session_id,
            },
            signal_of(request),
          );
        const service = sign_in_service(runtime, request.params);
        return sign_in_json(await in_force(() => service.cancel(request.params.session_id)));
      },
    );
    app.post<{ Params: { backend_key: string; session_id: string } }>(
      '/backends/:backend_key/sign-in/:session_id/return-url',
      async (request) => {
        const fields = body_fields(request.body);
        const return_url = fields.text('return_url');
        fields.finish();
        const machine_id = selected_machine(runtime, request.query);
        if (runtime.machine_backends !== undefined) {
          const controls = runtime.machine_backends?.(machine_id);
          if (!controls?.submit_return_url)
            throw new HttpError(503, 'The selected machine is unavailable.');
          const target = sign_in_target(request, machine_id);
          const result = await controls.submit_return_url(
            target,
            request.params.session_id,
            return_url!,
            { signal: signal_of(request) },
          );
          await refresh_changed_provider(
            runtime,
            machine_id,
            { ...target, operation: 'sign_in_return_url' },
            result,
            signal_of(request),
          );
          return result;
        }
        const service = sign_in_service(runtime, request.params, 'submit_return_url');
        return sign_in_json(
          await in_force(() => service.submit_return_url!(request.params.session_id, return_url!)),
        );
      },
    );
  };
}
