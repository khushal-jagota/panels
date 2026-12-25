import { createHash, randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import type { ServerResponse } from 'node:http';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { PlannerError } from '../core/contracts.ts';
import type { SettingsToMove } from '../core/moved_settings.ts';
import type { Database } from '../core/database/contracts.ts';
import type { WriteAdmission } from '../environments/write_admission.ts';
import type { ChecksumManifest, ServerStatePaths } from '../environments/server_state/contracts.ts';
import { CONNECTIONS_DATABASE_FILE } from '../connections/configuration.ts';
import { remove_logins_after_move } from '../connections/home_files.ts';
import { server_state_manifest } from '../environments/server_state/inventory.ts';
import { now_ms } from '../executor/clock.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import type { ServerMoveNotice } from '../executor/wire.generated.ts';
import { homes_that_move } from '../work_moves/homes_data.ts';
import { read_server_location } from '../server_link/data.ts';
import { parse_server_location, validate_server_address } from '../server_link/logic.ts';
import type { ServerLocation } from '../server_link/contracts.ts';
import { SERVER_LOCATION_PATH } from '../server_link/contracts.ts';
import { machine_is_present } from '../tickets/locale_configuration.ts';
import type {
  ServerMoveAttempt,
  ServerMoveFiles,
  ServerMoveHeldIdentity,
  ServerMoveIngress,
  ServerMoveInstruction,
  ServerMovePlatform,
  ServerMoveReportReply,
  ServerMoveView,
} from './contracts.ts';
import {
  SERVER_MOVE_ACTIVE_PHASES,
  SERVER_MOVE_DIRECTORY,
  SERVER_MOVE_HELD_IDENTITY_PATH,
} from './contracts.ts';
import {
  SERVER_MOVE_DRAIN_SECONDS,
  SERVER_MOVE_LIMIT_CHECK_SECONDS,
  SERVER_MOVE_PROBE_INTERVAL_SECONDS,
} from './configuration.ts';
import { ServerMoveAttemptStore } from './data/attempt_store.ts';
import type { ServerPackageCache } from './packages/cache.ts';
import type { StateCopy, StateCopyResult } from './state_copy.ts';
import {
  MOVE_BLOCKS_UPDATE,
  PAUSE_TOO_LONG,
  RESTARTED_DURING_MOVE,
  SERVER_MOVE_FAILABLE_PHASES,
  SERVER_MOVE_HOLDING_PHASES,
  TARGET_SILENT,
  awake_ms,
  instruction_applies,
  instruction_of,
  left_out_list,
  new_attempt,
  new_server_took_over,
  notice_applies,
  parse_move_report,
  parse_move_request,
  pause_begun,
  pause_expired,
  report_decision,
  start_refusal,
  startup_recovery,
  target_silent,
  transition,
  view_of,
} from './logic/run.ts';

export interface ServerMoveCoordinatorOptions {
  readonly database: Database;
  readonly data_directory: string;
  readonly database_path: string;
  readonly state_paths: () => ServerStatePaths;
  readonly revision: string | null;
  readonly trusted_ingress: ServerMoveIngress | null;
  readonly canonical_origin: string | null;
  readonly settings: SettingsToMove;
  /** Each secret by its place in the new server's folder. It can be anywhere on this machine. */
  readonly secrets: () => Promise<Readonly<Record<string, Buffer>>>;
  /** Ends what can still change a login, before the logins are copied and before they go. */
  readonly rest_connections: () => Promise<void>;
  readonly write_admission: WriteAdmission;
  readonly update_running: () => boolean;
  readonly packages: ServerPackageCache;
  /** Settles only after nothing writes the copy any more, also when its signal aborts. */
  readonly copy_state: StateCopy;
  readonly probe: (origin: string, path: string) => Promise<unknown>;
  readonly emit_change: () => void;
  readonly now?: () => number;
}

export interface ServerMoveFileSource {
  readonly path: string;
  readonly sha256: string | null;
  /**
   * Machine code on this machine still writes served files during the pause, so send current
   * bytes and report their digest or absence to `served_file_sent`.
   */
  readonly served: boolean;
}

/** Served files under this prefix may change in the pause (protocol step 6a). */
const SERVED_PREFIX = 'files/';

function own_origin(value: string | null): string | null {
  try {
    return value === null ? null : validate_server_address(value);
  } catch {
    return null;
  }
}
function held_identity(value: unknown): ServerMoveHeldIdentity | null {
  const move_id = (value as { move_id?: unknown } | null)?.move_id;
  return typeof move_id === 'string' ? { move_id } : null;
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function conflict(text: string): PlannerError {
  return new PlannerError('revision_conflict', text);
}

/** False if the signal ends first. */
async function settles(work: Promise<void>, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  const ended = Promise.withResolvers<boolean>();
  const subscription = addAbortListener(signal, () => ended.resolve(false));
  try {
    return await Promise.race([work.then(() => true), ended.promise]);
  } finally {
    subscription[Symbol.dispose]();
  }
}

export class ServerMoveCoordinator {
  private readonly options: ServerMoveCoordinatorOptions;
  private readonly store: ServerMoveAttemptStore;
  private readonly now: () => number;
  /** The homes that go to this server now. None starts while a server move runs. */
  homes_collected: () => readonly string[] = () => [];
  private current: ServerMoveAttempt | null;
  private listed: ChecksumManifest | null = null;
  private complete: ServerMoveFiles | null = null;
  private pausing: Promise<ServerMoveFiles> | null = null;
  /** Settles when the current pause no longer writes its copy folder. It never rejects. */
  private copying: Promise<void> = Promise.resolve();
  private run_lifetime = new AbortController();
  private limit_timer: ReturnType<typeof setInterval> | undefined;
  /** The time awake since the target last asked for something or took bytes. */
  private silent_ms = 0;
  private limits_checked_at_ms = 0;
  /** The answers that the target still waits for, with the bytes that its connection took. */
  private readonly open_answers = new Map<ServerResponse, { bytes: number; download: boolean }>();
  /** The paths that come from this run's copy folder: the database and the secrets. */
  private copied: ReadonlySet<string> = new Set();
  private probe_timer: ReturnType<typeof setInterval> | undefined;
  private probing = false;
  private readonly work = new Set<Promise<unknown>>();
  private stopped = false;

  constructor(options: ServerMoveCoordinatorOptions) {
    this.options = options;
    this.now = options.now ?? now_ms;
    this.store = new ServerMoveAttemptStore(options.data_directory);
    this.current = this.store.read();
  }

  /** A committing run stays held at startup and goes on asking the new address. */
  recover(): void {
    const attempt = this.current;
    const action = startup_recovery(attempt);
    if (action === 'fail') {
      this.current = transition(attempt!, 'failed', this.now(), { failure: RESTARTED_DURING_MOVE });
      this.save_failure(this.current);
      this.track(this.remove_copy(attempt!.move_id));
    } else if (action === 'probe') this.start_probe();
  }

  view(): ServerMoveView | null {
    return this.current === null ? null : view_of(this.current);
  }
  notice(machine_id: string): ServerMoveNotice | null {
    return notice_applies(this.current, machine_id) ? { move_id: this.current!.move_id } : null;
  }
  is_running(): boolean {
    return this.current !== null && SERVER_MOVE_ACTIVE_PHASES.has(this.current.phase);
  }
  holds_work(): boolean {
    return (
      this.pausing !== null ||
      (this.current !== null && SERVER_MOVE_HOLDING_PHASES.has(this.current.phase))
    );
  }
  update_refusal(): string | null {
    const phase = this.current?.phase;
    return phase !== undefined && (SERVER_MOVE_ACTIVE_PHASES.has(phase) || phase === 'moved')
      ? MOVE_BLOCKS_UPDATE
      : null;
  }

  start(target_machine_id: string, body: unknown): ServerMoveView {
    if (this.stopped)
      throw conflict('Regular Staff is shutting down. Try again after it restarts.');
    let request;
    try {
      request = parse_move_request(body, validate_server_address);
    } catch (error) {
      throw new PlannerError('validation', message(error));
    }
    const facts = this.options.database.read((sql) => {
      const machine = sql.get<{ is_home: number }>(
        'SELECT is_home FROM machines WHERE machine_id=? AND removed_at_ms IS NULL',
        [target_machine_id],
      );
      const platform = sql.get<{ platform: string }>(
        'SELECT platform FROM machine_executor_credentials WHERE machine_id=?',
        [target_machine_id],
      );
      const presence = machine ? read_presence(sql, target_machine_id) : null;
      return {
        location: read_server_location(sql),
        machine,
        platform: platform?.platform ?? null,
        homes_that_move: homes_that_move(sql, this.homes_collected()),
        present: machine ? machine_is_present(sql, this.now(), target_machine_id) : false,
        target_revision: presence?.identity?.application_revision ?? null,
      };
    });
    const refusal = start_refusal({
      update_running: this.options.update_running(),
      move_running: this.is_running(),
      server_active: facts.location?.state === 'active',
      homes_that_move: facts.homes_that_move,
      target_known: facts.machine !== undefined,
      target_runs_server: facts.machine?.is_home === 1,
      target_present: facts.present,
      target_revision: facts.target_revision,
      target_platform: facts.platform,
      server_revision: this.options.revision,
      requested_url: request.server_url,
      own_addresses: [
        facts.location?.server_url ?? null,
        own_origin(this.options.canonical_origin),
      ],
    });
    if (refusal !== null) throw new PlannerError('validation', refusal);
    const attempt = this.write(
      new_attempt({
        move_id: randomUUID(),
        target_machine_id,
        request,
        platform: facts.platform as ServerMovePlatform,
        revision: this.options.revision!,
        location: facts.location!,
        trusted_ingress: this.options.trusted_ingress,
        ...this.options.settings,
        now_ms: this.now(),
      }),
    );
    this.listed = this.complete = null;
    this.run_lifetime = new AbortController();
    this.start_limit_timer();
    this.track(this.prepare(attempt));
    return view_of(attempt);
  }

  private async prepare(attempt: ServerMoveAttempt): Promise<void> {
    try {
      const prepared = await this.options.packages.get(
        attempt.platform,
        attempt.revision,
        this.run_lifetime.signal,
      );
      if (!this.is_phase(attempt.move_id, 'preparing')) return;
      this.write(transition(this.current!, 'copying', this.now(), { package: prepared }));
    } catch (error) {
      await this.fail(attempt.move_id, `The server package could not be had: ${message(error)}`);
    }
  }

  private admitted(machine_id: string, move_id: string): ServerMoveAttempt {
    const attempt = this.current;
    if (
      attempt === null ||
      attempt.move_id !== move_id ||
      attempt.target_machine_id !== machine_id ||
      !SERVER_MOVE_ACTIVE_PHASES.has(attempt.phase)
    )
      throw new PlannerError('not_found', 'No active server move for this machine.');
    this.silent_ms = 0;
    return attempt;
  }
  /**
   * The routes give each answer that can take long. The target is alive while this server still
   * works on the answer, and while its connection takes bytes. A failed run cuts its downloads.
   */
  follow_answer(response: ServerResponse, download: boolean): void {
    this.open_answers.set(response, { bytes: response.socket?.bytesWritten ?? 0, download });
    response.once('close', () => this.open_answers.delete(response));
  }
  private hear_open_answers(): void {
    for (const [response, answer] of this.open_answers) {
      const bytes = response.socket?.bytesWritten ?? 0;
      if (response.headersSent && bytes === answer.bytes) continue;
      answer.bytes = bytes;
      this.silent_ms = 0;
    }
  }

  instruction(machine_id: string): ServerMoveInstruction {
    if (!instruction_applies(this.current, machine_id))
      throw new PlannerError('not_found', 'No server move for this machine.');
    this.silent_ms = 0;
    return instruction_of(this.current!);
  }

  package_path(machine_id: string, move_id: string): string {
    const attempt = this.admitted(machine_id, move_id);
    if (attempt.package === null) throw conflict('The server package is not ready yet.');
    return this.options.packages.archive_path(attempt.platform, attempt.revision);
  }

  async files(machine_id: string, move_id: string): Promise<ServerMoveFiles> {
    const attempt = this.admitted(machine_id, move_id);
    if (this.pausing !== null) return this.pausing;
    if (this.complete !== null) return this.complete;
    if (attempt.phase !== 'copying') throw conflict('The move is not copying yet.');
    let manifest: ChecksumManifest;
    const left_out: string[] = [];
    try {
      // A secret that cannot be read must be found before the pause.
      await this.options.secrets();
      manifest = await server_state_manifest(this.options.state_paths(), {
        database_copy: null,
        leave_out: (path) => left_out.push(path),
      });
    } catch (error) {
      throw conflict(`The state files could not be listed: ${message(error)}`);
    }
    if (this.is_phase(move_id, 'copying') && this.pausing === null) this.listed = manifest;
    return { complete: false, manifest, ...left_out_list(left_out) };
  }

  /** Only listed paths are served. The database name gives the checked copy. */
  file(machine_id: string, move_id: string, path: string): ServerMoveFileSource {
    this.admitted(machine_id, move_id);
    if (this.complete !== null) {
      if (!Object.hasOwn(this.complete.manifest, path))
        throw new PlannerError('not_found', 'This file is not listed.');
      const served = path.startsWith(SERVED_PREFIX);
      return {
        path: join(
          this.copied.has(path) ? this.copy_directory(move_id) : this.options.data_directory,
          path,
        ),
        sha256: served ? null : this.complete.manifest[path]!,
        served,
      };
    }
    if (this.listed === null || !Object.hasOwn(this.listed, path))
      throw new PlannerError('not_found', 'This file is not listed.');
    return { path: join(this.options.data_directory, path), sha256: null, served: false };
  }

  /** The complete list follows a served file that changed or vanished in the pause. */
  served_file_sent(move_id: string, path: string, sha256: string | null): void {
    const complete = this.complete;
    if (
      complete === null ||
      this.current?.move_id !== move_id ||
      !path.startsWith(SERVED_PREFIX) ||
      !Object.hasOwn(complete.manifest, path) ||
      complete.manifest[path] === sha256
    )
      return;
    const manifest = { ...complete.manifest };
    if (sha256 === null) delete manifest[path];
    else manifest[path] = sha256;
    this.complete = { ...complete, manifest };
  }

  pause(machine_id: string, move_id: string): Promise<ServerMoveFiles> {
    const attempt = this.admitted(machine_id, move_id);
    if (this.pausing !== null) return this.pausing;
    if (this.complete !== null) return Promise.resolve(this.complete);
    if (attempt.phase !== 'copying') return Promise.reject(conflict('The move is not copying.'));
    const pausing = this.make_pause(attempt).finally(() => {
      if (this.pausing === pausing) this.pausing = null;
    });
    this.pausing = pausing;
    this.track(pausing.catch(() => {}));
    return pausing;
  }

  private copy_directory(move_id: string): string {
    return join(this.options.data_directory, SERVER_MOVE_DIRECTORY, move_id);
  }
  private copy_path(move_id: string): string {
    return join(this.copy_directory(move_id), basename(this.options.database_path));
  }

  private async make_pause(attempt: ServerMoveAttempt): Promise<ServerMoveFiles> {
    const { write_admission: admission } = this.options;
    const { signal } = this.run_lifetime;
    const move_id = attempt.move_id;
    // Running work can still save its end, such as the card of a sign-in that just connected.
    admission.close('move', 'writes_closed', move_id);
    try {
      this.write(pause_begun(attempt, this.now()));
      const drain = AbortSignal.any([
        signal,
        AbortSignal.timeout(SERVER_MOVE_DRAIN_SECONDS * 1000),
      ]);
      const { rest_connections } = this.options;
      let rested = false;
      // Work can save, and start the connector again, while the connector ends.
      do {
        await admission.drain(drain);
        rested = await settles(rest_connections(), drain);
      } while (rested && !admission.drained);
      signal.throwIfAborted();
      // Nothing waits between the last look at the running work and this.
      if (rested) admission.close('move', 'sealed', move_id);
      if (!rested || !(await settles(rest_connections(), drain)))
        throw new Error(
          `running operations did not finish within ${SERVER_MOVE_DRAIN_SECONDS} seconds`,
        );
      signal.throwIfAborted();
      const copied = this.copy_state(move_id, signal);
      this.copying = copied.then(
        () => {},
        () => {},
      );
      const state = await copied;
      if (!this.is_phase(move_id, 'copying')) throw new Error('the move ended during the pause');
      const files: ServerMoveFiles = { complete: true, ...state };
      this.write(transition(this.current!, 'paused', this.now()));
      this.complete = files;
      return files;
    } catch (error) {
      // The copy goes first: on a full disk it can leave no room for the record of the failure.
      await this.remove_copy(move_id);
      await this.fail(move_id, `The pause did not complete: ${message(error)}`);
      throw conflict(`The pause did not complete: ${message(error)}`);
    }
  }

  private async copy_state(move_id: string, signal: AbortSignal): Promise<StateCopyResult> {
    await rm(this.copy_directory(move_id), { recursive: true, force: true });
    await mkdir(this.copy_directory(move_id), { recursive: true, mode: 0o700 });
    const copied = await this.options.copy_state(
      { paths: this.options.state_paths(), copy: this.copy_path(move_id) },
      signal,
    );
    const secrets = await this.options.secrets();
    for (const [path, content] of Object.entries(secrets)) {
      const copy = join(this.copy_directory(move_id), path);
      await mkdir(dirname(copy), { recursive: true, mode: 0o700 });
      await writeFile(copy, content, { mode: 0o600 });
      copied.manifest[path] = createHash('sha256').update(content).digest('hex');
    }
    this.copied = new Set([
      basename(this.options.database_path),
      CONNECTIONS_DATABASE_FILE,
      ...Object.keys(secrets),
    ]);
    return copied;
  }

  async report(machine_id: string, move_id: string, body: unknown): Promise<ServerMoveReportReply> {
    let report;
    try {
      report = parse_move_report(body);
    } catch (error) {
      throw new PlannerError('validation', message(error));
    }
    const attempt = this.admitted(machine_id, move_id);
    if (attempt.phase === 'committing') return { commit: true };
    if (report.state === 'failed') {
      await this.fail(move_id, `The target machine stopped the move: ${report.reason}`);
      return { commit: false };
    }
    if (attempt.phase !== 'paused') {
      await this.fail(move_id, 'The target machine reported a check before the pause.');
      return { commit: false };
    }
    let answer: ServerLocation | null = null;
    let held: ServerMoveHeldIdentity | null = null;
    try {
      const [location, identity] = await Promise.all([
        this.options.probe(attempt.server_url, SERVER_LOCATION_PATH),
        this.options.probe(attempt.server_url, SERVER_MOVE_HELD_IDENTITY_PATH),
      ]);
      answer = parse_server_location(location);
      held = held_identity(identity);
    } catch (error) {
      console.warn('The new server address did not answer the move check', error);
    }
    const settled = this.current;
    if (settled?.move_id !== move_id) return { commit: false };
    if (settled.phase === 'committing') return { commit: true };
    const decision = report_decision(settled, answer, held, this.now());
    if (!decision.commit) {
      await this.fail(move_id, decision.reason);
      return { commit: false };
    }
    // The point of no return is durable before the target hears it.
    this.write(transition(settled, 'committing', this.now()));
    this.stop_limit_timer();
    this.start_probe();
    return { commit: true };
  }

  async switched(machine_id: string, move_id: string): Promise<Record<string, never>> {
    const attempt = this.admitted(machine_id, move_id);
    if (attempt.phase !== 'committing') throw conflict('The move has not committed.');
    this.become_moved();
    return {};
  }

  /**
   * The database write must come before the run record, so a restart after it starts the address
   * responder.
   */
  private become_moved(): void {
    const attempt = this.current;
    if (attempt?.phase !== 'committing') return;
    this.options.database.write((tx) => {
      const location = read_server_location(tx);
      if (location?.state === 'moved') return;
      if (
        location === null ||
        location.server_id !== attempt.server_id ||
        location.move_number !== attempt.move_number
      )
        throw new Error('The server record changed during the move.');
      tx.run("UPDATE server_link SET state='moved', server_url=? WHERE singleton=1", [
        attempt.server_url,
      ]);
    });
    this.write(transition(attempt, 'moved', this.now()));
    this.stop_probe();
    // They hold secrets, and the new server has all of it.
    this.track(this.remove_copy(attempt.move_id));
    this.track(
      this.options
        .rest_connections()
        .then(() => remove_logins_after_move(this.options.data_directory))
        .catch((error: unknown) =>
          console.error('The logins of the moved server could not be removed', error),
        ),
    );
  }

  private start_probe(): void {
    if (this.probe_timer !== undefined || this.stopped) return;
    const ask = () => {
      const attempt = this.current;
      if (this.probing || attempt?.phase !== 'committing') return;
      this.probing = true;
      const probe = Promise.resolve()
        .then(() => this.options.probe(attempt.server_url, SERVER_LOCATION_PATH))
        .then((answer) => {
          if (new_server_took_over(attempt, parse_server_location(answer))) this.become_moved();
        })
        .catch(() => {})
        .finally(() => {
          this.probing = false;
        });
      this.track(probe);
    };
    this.probe_timer = setInterval(ask, SERVER_MOVE_PROBE_INTERVAL_SECONDS * 1000);
    this.probe_timer.unref();
    ask();
  }
  private stop_probe(): void {
    clearInterval(this.probe_timer);
    this.probe_timer = undefined;
  }
  private start_limit_timer(): void {
    this.stop_limit_timer();
    this.silent_ms = 0;
    this.limits_checked_at_ms = this.now();
    this.limit_timer = setInterval(
      () => this.check_limits(),
      SERVER_MOVE_LIMIT_CHECK_SECONDS * 1000,
    );
    this.limit_timer.unref();
  }
  /** One check of both limits. The timer calls it. */
  check_limits(): void {
    const now = this.now();
    this.silent_ms += awake_ms(this.limits_checked_at_ms, now);
    this.limits_checked_at_ms = now;
    this.hear_open_answers();
    const attempt = this.current;
    if (attempt === null) return;
    if (pause_expired(attempt, now)) this.track(this.fail(attempt.move_id, PAUSE_TOO_LONG));
    else if (target_silent(attempt, this.silent_ms))
      this.track(this.fail(attempt.move_id, TARGET_SILENT));
  }
  private stop_limit_timer(): void {
    clearInterval(this.limit_timer);
    this.limit_timer = undefined;
  }

  async fail(move_id: string, failure: string): Promise<boolean> {
    const attempt = this.current;
    if (attempt?.move_id !== move_id || !SERVER_MOVE_FAILABLE_PHASES.has(attempt.phase))
      return false;
    // Memory first: from here no report can commit, also when the record cannot be saved.
    const failed = transition(attempt, 'failed', this.now(), { failure });
    this.current = failed;
    console.warn(`The server move ${move_id} failed: ${failure}`);
    this.run_lifetime.abort();
    this.stop_limit_timer();
    // The machine can wake later. It gets no more bytes of this run, and each request a 404.
    for (const [response, { download }] of this.open_answers) if (download) response.destroy();
    // The abort ends a pause that still copies. Writes and a next run never wait for it.
    const { copying } = this;
    this.pausing = null;
    this.listed = this.complete = null;
    // A stopping server keeps its admission sealed; its restart starts without the pause.
    if (!this.stopped) this.lift(move_id);
    this.save_failure(failed);
    await copying;
    await this.remove_copy(move_id);
    return true;
  }
  /**
   * A full disk must not keep writes closed or stop the server. An older record left on disk is
   * from before the commit, so a restart fails that run again.
   */
  private save_failure(failed: ServerMoveAttempt): void {
    try {
      this.store.write(failed);
    } catch (error) {
      console.error(`The failure of the server move ${failed.move_id} could not be saved`, error);
    }
    this.options.emit_change();
  }
  private lift(move_id: string): void {
    this.options.write_admission.reopen('move', move_id);
  }
  private async remove_copy(move_id: string): Promise<void> {
    try {
      await rm(this.copy_directory(move_id), { recursive: true, force: true });
    } catch (error) {
      console.warn('The copy of an ended move could not be removed', error);
    }
  }

  private is_phase(move_id: string, phase: ServerMoveAttempt['phase']): boolean {
    return this.current?.move_id === move_id && this.current.phase === phase;
  }
  private write(attempt: ServerMoveAttempt): ServerMoveAttempt {
    this.current = this.store.write(attempt);
    this.options.emit_change();
    return attempt;
  }
  private track(work: Promise<unknown>): void {
    this.work.add(work);
    void work.finally(() => this.work.delete(work));
  }

  stop(): Promise<void> {
    this.stopped = true;
    this.stop_probe();
    this.stop_limit_timer();
    this.run_lifetime.abort();
    return this.settled();
  }
  settled(): Promise<void> {
    return Promise.allSettled([...this.work]).then(() => {});
  }
}
