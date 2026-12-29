/** The pasted text carries a one-time code that the engine must never log, store or return. */
import { setTimeout as pause } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { PROTOCOL_VERSION, ndJsonStream } from '@agentclientprotocol/sdk/unstable';
import type { InitializeResponse } from '@agentclientprotocol/sdk/unstable';
import { path_is_within } from '../../core/path_containment.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import type { OwnedChildProcesses, StopOptions } from '../../lifecycle/contracts.ts';
import { spawn_owned_process } from '../../lifecycle/owned_processes.ts';
import type { OwnedProcess } from '../../lifecycle/owned_processes.ts';
import { authentication_state } from '../acp/authentication.ts';
import { AcpClient } from '../acp/client.ts';
import { CHILD_OUTPUT_LINE_LIMIT_BYTES } from '../acp/configuration.ts';
import type { ExecutorDriver } from '../core/executor.ts';
import { driver_environment } from '../core/environment.ts';
import type { DriverManifest } from '../core/manifest.ts';
import {
  SignInReturnUrlRefused,
  SignInUnavailable,
  UnknownSignInSession,
} from '../core/sign_in.ts';
import type {
  AcpDelegatedSignInRecipe,
  CommandSignInRecipe,
  DriverSignInController,
  SignInAnswer,
  SignInPaste,
  SignInSession,
  SignInState,
  SignOutRecipe,
} from '../core/sign_in.ts';

export interface SignInEngineBounds {
  readonly link_seconds: number;
  readonly session_seconds: number;
  readonly exchange_seconds: number;
  readonly sign_out_seconds: number;
  readonly saved_login_tries: number;
  readonly status_poll_seconds: number;
}
export const SIGN_IN_ENGINE_BOUNDS: SignInEngineBounds = {
  link_seconds: 60,
  session_seconds: 15 * 60,
  exchange_seconds: 60,
  sign_out_seconds: 60,
  // OpenCode 2.0 misses the login in four of five runs. `sign_out_seconds` still ends all tries.
  saved_login_tries: 20,
  status_poll_seconds: 10,
};
export interface SignInReading {
  readonly status: 'authenticated' | 'unauthenticated' | 'unknown';
  readonly account_label: string | null;
}
export interface SignInEngineHost {
  readonly sign_in_environment?: ExecutorDriver['sign_in_environment'];
  readonly saved_logins?: ExecutorDriver['saved_logins'];
  readonly label: string;
  readonly manifest: Pick<DriverManifest, 'home' | 'sign_in' | 'sign_out'>;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly home: string | null;
  executable(): string;
  executable_stamp?(): string;
  readonly child_processes: OwnedChildProcesses;
  /** Gets all that the sign-in command printed, if it failed by itself. */
  command_failed?(output: string): void;
  read_login(signal: AbortSignal, model_prefix?: string): Promise<SignInReading>;
  before_sign_out?(): Promise<void>;
  readonly platform?: NodeJS.Platform;
  now?(): Date;
  readonly bounds?: Partial<SignInEngineBounds>;
}

const LAST_OUTPUT_MS = 1000;
const OUTPUT_LIMIT_CHARACTERS = 64 * 1024;
const PASTE_LIMIT_CHARACTERS = 16_384;
/** A hidden terminal this wide keeps a long link on one line. */
const TERMINAL_COLUMNS = 1000;
const TERMINAL_ROWS = 50;
// CSI, OSC (ended by BEL or ST) and two-character escapes, as terminal apps print them.
// eslint-disable-next-line no-control-regex
const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]|\r/g;

export function plain_output(text: string): string {
  return text.replace(ESCAPES, '');
}
function shell_quote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}
/**
 * The argv that runs `argv` in a hidden terminal through the system `script` tool, which both
 * Linux and macOS ship. Regular Staff adds no terminal library and no native addon for this.
 */
export function in_terminal(argv: readonly string[], platform: NodeJS.Platform): string[] {
  const size = `stty cols ${TERMINAL_COLUMNS} rows ${TERMINAL_ROWS} 2>/dev/null; exec`;
  // Node gives a child a socket as its input, and the macOS `script` ends at once on a socket. It
  // takes a pipe. bash becomes `script`, so the run still ends when the agent does.
  if (platform === 'darwin')
    return [
      '/bin/bash',
      '-c',
      'exec script -q /dev/null /bin/sh -c "$0" sh "$@" < <(exec cat)',
      `${size} "$@"`,
      ...argv,
    ];
  return ['script', '-q', '-e', '-c', `${size} ${argv.map(shell_quote).join(' ')}`, '/dev/null'];
}

/** How long a killed login has to be gone before its ordinary stop goes on. */
const KILLED_EXIT_MS = 5000;
const CUT_ESCAPE = /\x1b(?:\][^\x07\x1b]*\x1b?|\[[0-?]*[ -/]*)?$/;
/** The first match, only when more output follows it, so a chunk boundary did not cut it. */
function followed(pattern: RegExp, text: string): RegExpExecArray | null {
  const match = pattern.exec(text);
  return match !== null && match.index + match[0].length < text.length ? match : null;
}
/** How long the agent must stay quiet before a link at the end of its output counts. */
const QUIET_MS = 500;

export interface Offer {
  readonly link: string;
  readonly code: string | null;
}
/**
 * Each prompt is looked for only in the output after the previous answer, so an answer is never
 * sent twice for one screen.
 */
export class OutputReader {
  private readonly recipe: Pick<CommandSignInRecipe, 'link' | 'code' | 'answers'>;
  text = '';
  private held = '';
  private answered_until = 0;
  private next_answer = 0;
  private link: string | null = null;
  private code: string | null = null;
  constructor(recipe: Pick<CommandSignInRecipe, 'link' | 'code' | 'answers'>) {
    this.recipe = recipe;
  }
  add(chunk: string): string[] {
    const joined = this.held + chunk;
    const cut = CUT_ESCAPE.exec(joined);
    this.held = cut !== null && cut[0].length <= 256 ? cut[0] : '';
    this.text += plain_output(joined.slice(0, joined.length - this.held.length));
    if (this.text.length > OUTPUT_LIMIT_CHARACTERS) {
      const cut = this.text.length - OUTPUT_LIMIT_CHARACTERS;
      this.text = this.text.slice(cut);
      this.answered_until = Math.max(0, this.answered_until - cut);
    }
    const sends: string[] = [];
    const answers: readonly SignInAnswer[] = this.recipe.answers ?? [];
    while (this.next_answer < answers.length) {
      const answer = answers[this.next_answer]!;
      const match = answer.prompt.exec(this.text.slice(this.answered_until));
      if (match === null) break;
      this.answered_until += match.index + match[0].length;
      this.next_answer += 1;
      sends.push(answer.send.replace(/\$(\d)/g, (_, group: string) => match[Number(group)] ?? ''));
    }
    this.link ??= followed(this.recipe.link, this.text)?.[0] ?? null;
    if (this.recipe.code !== undefined)
      this.code ??= followed(this.recipe.code, this.text)?.[1] ?? null;
    return sends;
  }
  /**
   * A link or code at the very end of the output may be cut, so it counts only after more output
   * or once the agent goes quiet.
   */
  offer(quiet = false): Offer | null {
    if (quiet) {
      this.link ??= this.recipe.link.exec(this.text)?.[0] ?? null;
      if (this.recipe.code !== undefined)
        this.code ??= this.recipe.code.exec(this.text)?.[1] ?? null;
    }
    if (this.link === null) return null;
    if (this.recipe.code !== undefined && this.code === null) return null;
    return { link: this.link, code: this.code };
  }
}

function single_parameter(url: URL, name: string): string | null {
  const values = url.searchParams.getAll(name);
  return values.length === 1 && values[0] !== '' ? values[0]! : null;
}
export function link_state(link: string, paste: SignInPaste & { kind: 'address' }): string | null {
  if (!URL.canParse(link)) return null;
  const url = new URL(link);
  if (single_parameter(url, 'redirect_uri') !== paste.return_address) return null;
  const state = single_parameter(url, paste.state_parameter);
  return state !== null && state.length <= 512 && !/\s/.test(state) ? state : null;
}
export type PasteReading =
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'accepted' }
  | { readonly kind: 'denied' };
const NOT_THIS_SIGN_IN = 'That address does not belong to this sign-in.';
export function read_paste(text: string, paste: SignInPaste, state: string | null): PasteReading {
  const refused = (reason: string) => ({ kind: 'refused', reason }) as const;
  // A newline would reach the agent's input as a second answer.
  if (text.length === 0 || text.length > PASTE_LIMIT_CHARACTERS || /\s/.test(text))
    return refused(
      paste.kind === 'code'
        ? 'Paste the code the sign-in page shows, on its own.'
        : 'Paste the whole address the browser ended on after the sign-in.',
    );
  if (paste.kind === 'code') return { kind: 'accepted' };
  if (!URL.canParse(text))
    return refused('Paste the whole address the browser ended on after the sign-in.');
  const url = new URL(text);
  const expected = new URL(paste.return_address);
  if (
    url.origin !== expected.origin ||
    url.pathname !== expected.pathname ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== ''
  )
    return refused(NOT_THIS_SIGN_IN);
  const states = url.searchParams.getAll(paste.state_parameter);
  if (states.length !== 1 || states[0] !== state) return refused(NOT_THIS_SIGN_IN);
  const codes = url.searchParams.getAll('code');
  const errors = url.searchParams.getAll('error');
  const one_code = codes.length === 1 && codes[0] !== '' && errors.length === 0;
  const one_error = errors.length === 1 && errors[0] !== '' && codes.length === 0;
  if (!one_code && !one_error) return refused('That address does not carry one sign-in answer.');
  return one_error ? { kind: 'denied' } : { kind: 'accepted' };
}

interface Run {
  readonly owned: OwnedProcess;
  readonly exit_code: Promise<number | null>;
  /** The last output can come after the exit. */
  readonly output_ended: Promise<unknown>;
  send(line: string): Promise<void>;
  stop(options?: StopOptions): Promise<void>;
}
async function start_run(
  argv: readonly string[],
  terminal: boolean,
  host: SignInEngineHost,
  environment: Record<string, string>,
  on_output: (text: string) => void,
): Promise<Run> {
  const cwd = await mkdtemp(join(tmpdir(), 'panels-sign-in-'));
  const held: { owned: OwnedProcess | null } = { owned: null };
  let stopping: Promise<void> | null = null;
  const stop = (options?: StopOptions) =>
    (stopping ??= (async () => {
      try {
        // A login launcher can leave its real agent in its group, deaf to SIGTERM (Cline). Once the
        // launcher exits, its group is never signalled again, so kill the whole group while the
        // launcher lives. A login has nothing to save. In a terminal, `script` passes SIGTERM on to
        // the agent, which runs in a session of its own that a group kill would not reach.
        if (!terminal && held.owned?.signal('SIGKILL'))
          // macOS refuses a second signal to a killed group until its launcher is collected.
          await observe_promise(held.owned.exited, KILLED_EXIT_MS);
        await held.owned?.stop(options);
      } finally {
        await rm(cwd, { recursive: true, force: true }).catch(() =>
          console.warn(`${host.label} sign-in did not remove its directory`),
        );
      }
    })());
  let owned: OwnedProcess;
  try {
    owned = await spawn_owned_process(
      terminal ? in_terminal(argv, host.platform ?? process.platform) : argv,
      {
        child_processes: host.child_processes,
        on_created: (created) => {
          held.owned = created;
        },
        // util-linux `script -c` runs its command with $SHELL, and the command is POSIX shell.
        environment: terminal ? { ...environment, SHELL: '/bin/sh' } : environment,
        working_directory: cwd,
      },
    );
  } catch (error) {
    await stop();
    throw error;
  }
  for (const stream of [owned.child.stdout, owned.child.stderr]) {
    const decoder = new StringDecoder('utf8');
    // The streams keep flowing to the end, so the agent never blocks on a full pipe.
    stream.on('data', (chunk: Buffer) => on_output(decoder.write(chunk)));
  }
  const ending = terminal ? '\r' : '\n';
  const output_ended = Promise.all(
    [owned.child.stdout, owned.child.stderr].map(
      (stream) => new Promise<void>((resolve_end) => stream.once('close', () => resolve_end())),
    ),
  );
  return {
    owned,
    output_ended,
    exit_code: owned.exited.then(() => owned.child.exitCode),
    send: (line) =>
      new Promise<void>((resolve_send, reject) =>
        owned.child.stdin.write(`${line}${ending}`, (error) =>
          error ? reject(error) : resolve_send(),
        ),
      ),
    stop,
  };
}

class Answering {
  private run: Run | null = null;
  private waiting: string[] = [];
  private sending: Promise<void> = Promise.resolve();
  queue(lines: readonly string[]): void {
    this.waiting.push(...lines);
    this.flush();
  }
  attach(run: Run): void {
    this.run = run;
    this.flush();
  }
  private flush(): void {
    const run = this.run;
    if (run === null) return;
    for (const line of this.waiting.splice(0))
      this.sending = this.sending.then(() => run.send(line)).catch(() => {});
  }
}
class SignInEnvironmentRefused extends SignInUnavailable {}
class SignOutCommandFailed extends Error {}
/** The saved logins themselves show it, so no older card can say otherwise. */
class SavedLoginStays extends SignInUnavailable {}

/** The environment a sign-in or sign-out runs with: no Regular Staff settings, keys or tokens. */
function run_environment(
  host: SignInEngineHost,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  let overrides;
  try {
    overrides = host.sign_in_environment?.(host.environment);
  } catch (error) {
    throw new SignInEnvironmentRefused(reason(error));
  }
  return {
    ...driver_environment(host.environment, host.manifest.home, ['LANG', 'LC_ALL', 'TMPDIR']),
    ...extra,
    ...Object.fromEntries(overrides ?? []),
  };
}
function expand_arguments(argv: readonly string[], home: string | null): string[] {
  return argv.map((argument) => {
    if (!argument.includes('{home}')) return argument;
    if (home === null) throw new SignInUnavailable('This agent has no home on this machine.');
    return argument.replaceAll('{home}', home);
  });
}
function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function with_acp<T>(
  host: SignInEngineHost,
  args: readonly string[],
  signal: AbortSignal,
  stop_options: () => StopOptions | undefined,
  use: (client: AcpClient, close: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const cwd = await mkdtemp(join(tmpdir(), 'panels-sign-in-'));
  const held: { owned: OwnedProcess | null } = { owned: null };
  let client: AcpClient | null = null;
  let closing: Promise<void> | null = null;
  const close = () =>
    (closing ??= (async () => {
      client?.close();
      try {
        await held.owned?.stop(stop_options());
      } finally {
        await rm(cwd, { recursive: true, force: true }).catch(() =>
          console.warn(`${host.label} sign-in did not remove its directory`),
        );
      }
    })());
  try {
    const owned = await spawn_owned_process(
      [host.executable(), ...expand_arguments(args, host.home)],
      {
        child_processes: host.child_processes,
        on_created: (created) => {
          held.owned = created;
        },
        environment: run_environment(host),
        working_directory: cwd,
      },
    );
    owned.child.stderr.resume();
    signal.throwIfAborted();
    client = new AcpClient(
      ndJsonStream(
        Writable.toWeb(owned.child.stdin),
        Readable.toWeb(owned.child.stdout) as ReadableStream<Uint8Array>,
        { maxMessageBytes: CHILD_OUTPUT_LINE_LIMIT_BYTES },
      ),
    );
    return await use(client, close);
  } catch (error) {
    await close();
    throw error;
  }
}
async function initialize(
  client: AcpClient,
  meta: Record<string, unknown> | undefined,
  signal: AbortSignal,
): Promise<InitializeResponse> {
  return client.request<InitializeResponse>(
    'initialize',
    {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: meta === undefined ? {} : { _meta: meta },
      clientInfo: { name: 'panels', title: 'Regular Staff', version: '2.0.0' },
    },
    { signal },
  );
}

interface Session {
  readonly session_id: string;
  readonly started_at: Date;
  readonly deadline_at: Date;
  readonly offer: Offer;
  readonly state_token: string | null;
  readonly hand: ((text: string) => Promise<'accepted' | 'refused' | 'late'>) | null;
  readonly finished: Promise<boolean>;
  stop(options?: StopOptions): Promise<void>;
  state: SignInState;
  detail: string | null;
  account_label: string | null;
  reaper: ReturnType<typeof setTimeout> | null;
  observer: { controller: AbortController; finished: Promise<void> } | null;
}

/** One sign-in in force at a time on this machine. Every change of state happens under one lock. */
export class SignInEngine implements DriverSignInController {
  private readonly host: SignInEngineHost;
  private readonly bounds: SignInEngineBounds;
  private readonly shutting_down = new AbortController();
  private stop_options: StopOptions | undefined;
  private session: Session | null = null;
  private command_stamp?: string;
  private command_result?: {
    status: SignInReading['status'];
    at: string;
    stamp: string | undefined;
  };
  command_login() {
    if (this.command_result && this.command_result.stamp !== this.host.executable_stamp?.())
      this.command_result = undefined;
    return this.command_result;
  }
  private record_command(status: SignInReading['status']) {
    this.command_result = {
      status,
      at: (this.host.now?.() ?? new Date()).toISOString(),
      stamp: this.command_stamp,
    };
  }
  private lock: Promise<void> = Promise.resolve();
  readonly sign_out?: () => Promise<void>;
  readonly sign_out_for_removal?: () => Promise<'confirmed' | 'unconfirmed'>;

  constructor(host: SignInEngineHost) {
    this.host = host;
    this.bounds = { ...SIGN_IN_ENGINE_BOUNDS, ...host.bounds };
    if (host.manifest.sign_out !== undefined) {
      this.sign_out = () => this.sign_out_now();
      this.sign_out_for_removal = () => this.sign_out_and_confirm();
    }
  }
  read(): SignInSession | null {
    return this.session === null ? null : this.view(this.session);
  }
  start(): Promise<SignInSession> {
    return this.with_lock(async () => {
      if (this.shutting_down.signal.aborted)
        throw new SignInUnavailable(`${this.host.label} sign-in is shut down.`);
      if (this.session !== null && this.waiting(this.session)) return this.view(this.session);
      return this.start_session();
    });
  }
  cancel(session_id: string): Promise<SignInSession> {
    return this.with_lock(async () => {
      const session = this.in_force(session_id);
      if (!this.waiting(session)) return this.view(session);
      return this.settle(session, 'ended', 'The sign-in was cancelled.');
    });
  }
  /** Ends a sign-in that still waits, and shows none from now on. */
  forget(detail: string): Promise<void> {
    return this.with_lock(async () => {
      if (this.session !== null && this.waiting(this.session))
        await this.settle(this.session, 'ended', detail);
      this.session = null;
    });
  }
  submit_return_url(session_id: string, text: string): Promise<SignInSession> {
    return this.with_lock(async () => {
      const session = this.in_force(session_id);
      const paste = this.paste();
      if (session.state !== 'awaiting_return_url' || session.hand === null || paste === null)
        return this.view(session);
      const reading = read_paste(text, paste, session.state_token);
      // The session stays in force, so a mistyped paste can be corrected.
      if (reading.kind === 'refused') throw new SignInReturnUrlRefused(reading.reason);
      if (reading.kind === 'denied')
        return this.settle(session, 'ended', 'The sign-in was not approved. Start sign-in again.');
      let outcome: 'accepted' | 'refused' | 'late';
      try {
        outcome = await session.hand(text);
      } catch {
        return this.settle(
          session,
          'ended',
          `Regular Staff could not hand the ${paste.kind} to ${this.host.label}.`,
        );
      }
      if (outcome === 'late')
        return this.settle(
          session,
          'ended',
          `${this.host.label} did not finish the sign-in in time.`,
        );
      if (outcome === 'refused')
        return this.settle(
          session,
          'ended',
          `${this.host.label} did not accept that ${paste.kind}. Start sign-in again.`,
        );
      return this.confirm(session);
    });
  }
  async shutdown(options?: StopOptions): Promise<void> {
    this.stop_options ??= options;
    if (!this.shutting_down.signal.aborted)
      this.shutting_down.abort(new Error(`${this.host.label} sign-in is shut down`));
    await this.with_lock(async () => {
      if (this.session !== null && this.waiting(this.session))
        await this.settle(
          this.session,
          'ended',
          'Regular Staff stopped this sign-in when it shut down.',
        );
    });
  }

  private paste(): SignInPaste | null {
    const recipe = this.host.manifest.sign_in;
    return recipe?.kind === 'command' ? (recipe.paste ?? null) : null;
  }
  private waiting(session: Session): boolean {
    return session.state === 'pending' || session.state === 'awaiting_return_url';
  }
  private view(session: Session): SignInSession {
    const open = this.waiting(session);
    return {
      session_id: session.session_id,
      state: session.state,
      verification_url: open ? session.offer.link : null,
      user_code: open ? session.offer.code : null,
      started_at: session.started_at,
      deadline_at: session.deadline_at,
      detail: session.detail,
      account_label: session.account_label,
      paste: session.state === 'awaiting_return_url' ? (this.paste()?.kind ?? null) : null,
    };
  }
  private with_lock<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.lock.then(operation);
    this.lock = task.then(
      () => {},
      () => {},
    );
    return task;
  }
  private in_force(session_id: string): Session {
    if (this.session === null || this.session.session_id !== session_id)
      throw new UnknownSignInSession(session_id);
    return this.session;
  }
  private within(seconds: number): AbortSignal {
    return AbortSignal.any([AbortSignal.timeout(seconds * 1000), this.shutting_down.signal]);
  }

  private async start_session(): Promise<SignInSession> {
    const recipe = this.host.manifest.sign_in;
    if (recipe === undefined)
      throw new SignInUnavailable(`${this.host.label} cannot sign in from Regular Staff.`);
    this.command_stamp = this.host.executable_stamp?.();
    const begun =
      recipe.kind === 'command' ? await this.start_command(recipe) : await this.start_acp(recipe);
    const started_at = (this.host.now ?? (() => new Date()))();
    const session: Session = {
      ...begun,
      session_id: randomBytes(12).toString('base64url'),
      started_at,
      deadline_at: new Date(started_at.getTime() + this.bounds.session_seconds * 1000),
      state: begun.hand === null ? 'pending' : 'awaiting_return_url',
      detail: null,
      account_label: null,
      reaper: null,
      observer: null,
    };
    this.session = session;
    session.reaper = setTimeout(
      () => this.end_if_waiting(session, 'Regular Staff stopped waiting after its own time limit.'),
      this.bounds.session_seconds * 1000,
    );
    void session.finished.then(
      (succeeded) => this.finished_by_itself(session, succeeded),
      () => this.finished_by_itself(session, false),
    );
    const logout = this.host.manifest.sign_out;
    if (
      recipe.kind === 'command' &&
      recipe.keeps_running &&
      begun.hand === null &&
      logout?.kind === 'acp'
    ) {
      const controller = new AbortController();
      const finished = this.watch_login(session, logout.arguments, controller.signal);
      session.observer = { controller, finished };
    }
    return this.view(session);
  }

  private async start_command(
    recipe: CommandSignInRecipe,
    login: readonly string[] = recipe.arguments,
  ): Promise<Omit<Session, Mutable>> {
    const reader = new OutputReader(recipe);
    const offered = Promise.withResolvers<Offer>();
    void offered.promise.catch(() => {});
    const answering = new Answering();
    let quiet: ReturnType<typeof setTimeout> | undefined;
    void offered.promise.finally(() => clearTimeout(quiet)).catch(() => {});
    let run: Run;
    const argv = [this.host.executable(), ...expand_arguments(login, this.host.home)];
    try {
      run = await start_run(
        argv,
        recipe.terminal === true,
        this.host,
        run_environment(this.host, recipe.environment),
        (text) => {
          answering.queue(reader.add(text));
          const offer = reader.offer();
          if (offer !== null) offered.resolve(offer);
          clearTimeout(quiet);
          quiet = setTimeout(() => {
            const settled = reader.offer(true);
            if (settled !== null) offered.resolve(settled);
          }, QUIET_MS);
        },
      );
      answering.attach(run);
    } catch (error) {
      throw new SignInUnavailable(
        `Regular Staff could not start ${this.host.label} to sign in: ${reason(error)}`,
      );
    }
    void run.exit_code.then(() =>
      offered.reject(new Error(`${this.host.label} stopped before it offered a sign-in link.`)),
    );
    const waited = await observe_promise(
      offered.promise,
      this.within(this.bounds.link_seconds),
    ).catch((error: unknown) => error as Error);
    if (waited instanceof Error || !waited.completed) {
      await run.stop(this.stop_options);
      if (waited instanceof Error && recipe.older_arguments && login === recipe.arguments)
        return this.start_command(recipe, recipe.older_arguments);
      throw new SignInUnavailable(
        waited instanceof Error
          ? waited.message
          : `${this.host.label} did not offer a sign-in link in time.`,
      );
    }
    const offer = waited.value;
    let state_token: string | null = null;
    if (recipe.paste?.kind === 'address') {
      state_token = link_state(offer.link, recipe.paste);
      if (state_token === null) {
        await run.stop(this.stop_options);
        throw new SignInUnavailable(
          `${this.host.label} offered a sign-in link that does not return to ${recipe.paste.return_address}.`,
        );
      }
    }
    let handed = false;
    const hand =
      recipe.paste === undefined
        ? null
        : async (text: string) => {
            handed = true;
            await run.send(text);
            const exit = await observe_promise(
              run.exit_code,
              this.within(this.bounds.exchange_seconds),
            );
            if (!exit.completed) return 'late' as const;
            return exit.value === 0 ? ('accepted' as const) : ('refused' as const);
          };
    return {
      offer,
      state_token,
      hand,
      finished: run.exit_code.then(async (code) => {
        if (handed) return await new Promise<never>(() => {});
        if (code !== 0 && this.host.command_failed) {
          await observe_promise(run.output_ended, LAST_OUTPUT_MS);
          this.host.command_failed(reader.text);
        }
        return code === 0;
      }),
      stop: (options) => run.stop(options),
    };
  }

  private async start_acp(recipe: AcpDelegatedSignInRecipe): Promise<Omit<Session, Mutable>> {
    const signal = this.within(this.bounds.link_seconds);
    try {
      return await with_acp(
        this.host,
        recipe.arguments,
        signal,
        () => this.stop_options,
        async (client, close) => {
          const initialized = await initialize(client, { [recipe.method_id]: true }, signal);
          if (!initialized.authMethods?.some((method) => method.id === recipe.method_id))
            throw new Error(`${this.host.label} does not offer ${recipe.method_id} sign-in.`);
          const started = await client.request<{ _meta?: Record<string, unknown> }>(
            'authenticate',
            { methodId: recipe.method_id },
            { signal },
          );
          const meta = started._meta?.[recipe.method_id] as Record<string, unknown> | undefined;
          const text = (name: string) =>
            typeof meta?.[name] === 'string' && meta[name] !== '' ? (meta[name] as string) : null;
          const link =
            text('verificationUriComplete') ?? text('verificationUri') ?? text('signInUrl');
          const attempt = text('attemptId');
          if (link === null || attempt === null)
            throw new Error(`${this.host.label} did not hand over a sign-in link.`);
          const completing = client.request(
            'authenticate',
            // Vibe reads only declared fields and the flattened _meta, and drops these at the top
            // level.
            { methodId: recipe.method_id, _meta: { action: 'complete', attemptId: attempt } },
            { signal: this.within(this.bounds.session_seconds) },
          );
          return {
            offer: { link, code: text('userCode') },
            state_token: null,
            hand: null,
            finished: completing.then(
              () => true,
              () => false,
            ),
            stop: close,
          };
        },
      );
    } catch (error) {
      throw new SignInUnavailable(
        `Regular Staff could not start ${this.host.label} to sign in: ${reason(error)}`,
      );
    }
  }

  private finished_by_itself(session: Session, succeeded: boolean): void {
    void this.with_lock(async () => {
      if (this.session !== session || !this.waiting(session)) return;
      const paste = this.paste();
      const browser_can_finish = paste?.kind === 'code' && paste.browser_can_finish;
      if (!succeeded || session.observer || (session.state !== 'pending' && !browser_can_finish)) {
        await this.settle(
          session,
          'ended',
          `${this.host.label} stopped before the sign-in finished.`,
        );
        return;
      }
      const recipe = this.host.manifest.sign_in;
      if (recipe?.kind === 'command' && recipe.confirms_on_exit) {
        this.record_command('authenticated');
        if (!this.command_login()) {
          await this.settle(
            session,
            'unconfirmed',
            `${this.host.label} reported a sign-in, but Regular Staff could not confirm it.`,
          );
          return;
        }
        await this.settle(session, 'confirmed', 'Signed in.');
        return;
      }
      await this.confirm(session);
    }).catch(() => console.warn(`${this.host.label} sign-in: settlement failed`));
  }
  /** One supervised connection for this attempt. A pre-existing login proves nothing. */
  private async watch_login(
    session: Session,
    args: readonly string[],
    cancel: AbortSignal,
  ): Promise<void> {
    const signal = AbortSignal.any([cancel, this.within(this.bounds.session_seconds)]);
    const limit = () => AbortSignal.any([signal, this.within(this.bounds.status_poll_seconds)]);
    try {
      await with_acp(
        this.host,
        args,
        signal,
        () => this.stop_options,
        async (client, close) => {
          try {
            const info = await initialize(client, undefined, limit());
            if (!info.agentCapabilities?.auth?.status) return;
            let signed_out = false;
            while (!signal.aborted) {
              const state = await authentication_state(client, limit());
              if (state === 'unauthenticated') signed_out = true;
              if (state === 'authenticated' && signed_out && !signal.aborted) {
                void this.with_lock(async () => {
                  if (this.session === session && session.state === 'pending' && !signal.aborted)
                    await this.settle(session, 'confirmed', 'Signed in.');
                }).catch(() => console.warn('Sign-in settlement failed.'));
                return;
              }
              await pause(this.bounds.status_poll_seconds * 1000, undefined, { signal });
            }
          } finally {
            await close();
          }
        },
      );
    } catch {
      // An unavailable status channel leaves the terminal and its original deadline alone.
    }
  }
  private async confirm(session: Session): Promise<SignInSession> {
    await session.stop(this.stop_options);
    // Only a completed attempt can supersede an earlier logout. Do not feed that
    // old refusal back into the check for this attempt.
    this.command_result = undefined;
    const recipe = this.host.manifest.sign_in;
    const prefix = recipe?.kind === 'command' ? recipe.confirm_model_prefix : undefined;
    let reading: SignInReading;
    try {
      reading = await this.host.read_login(this.within(this.bounds.exchange_seconds), prefix);
    } catch {
      this.record_command('unknown');
      return this.settle(
        session,
        'unconfirmed',
        `${this.host.label} reported a sign-in, but Regular Staff could not read its status to confirm it.`,
      );
    }
    if (reading.status === 'authenticated') {
      if (prefix) this.record_command('authenticated');
      return this.settle(session, 'confirmed', 'Signed in.', reading.account_label);
    }
    this.record_command(reading.status);
    return this.settle(
      session,
      'unconfirmed',
      reading.status === 'unauthenticated'
        ? `${this.host.label} reported a sign-in, but its status still reads signed out.`
        : `${this.host.label} reported a sign-in, but Regular Staff could not confirm it.`,
    );
  }
  private end_if_waiting(session: Session, detail: string): void {
    void this.with_lock(async () => {
      if (this.session === session && this.waiting(session))
        await this.settle(session, 'ended', detail);
    }).catch(() => console.warn(`${this.host.label} sign-in: settlement failed`));
  }
  private async settle(
    session: Session,
    state: SignInState,
    detail: string,
    account_label: string | null = null,
  ): Promise<SignInSession> {
    if (session.reaper !== null) clearTimeout(session.reaper);
    session.observer?.controller.abort();
    await session.observer?.finished;
    session.reaper = null;
    session.observer = null;
    session.state = state;
    session.detail = detail;
    session.account_label = account_label;
    await session.stop(this.stop_options);
    return this.view(session);
  }

  private sign_out_now(): Promise<void> {
    return this.with_lock(async () => {
      if (this.session !== null && this.waiting(this.session))
        await this.settle(this.session, 'ended', 'The sign-in was cancelled by sign-out.');
      try {
        await this.host.before_sign_out?.();
        await this.run_sign_out(this.host.manifest.sign_out!);
      } catch (error) {
        // A refused environment must never start a status probe or count as a logout.
        if (error instanceof SignInEnvironmentRefused || error instanceof SavedLoginStays)
          throw error;
        // Some agents refuse to sign out when nothing is signed in (Vibe). That is the outcome asked for.
        if (!(await this.reads_signed_out()))
          throw new SignInUnavailable(
            `Regular Staff could not sign ${this.host.label} out: ${reason(error)}`,
          );
      }
      const recipe = this.host.manifest.sign_in;
      if (recipe && !(recipe.kind === 'command' && recipe.keeps_running)) {
        this.command_stamp = this.host.executable_stamp?.();
        this.record_command('unauthenticated');
      }
      this.session = null;
    });
  }
  private sign_out_and_confirm(): Promise<'confirmed' | 'unconfirmed'> {
    return this.with_lock(async () => {
      if (this.session !== null && this.waiting(this.session))
        await this.settle(this.session, 'ended', 'The sign-in was cancelled by sign-out.');
      // An agent can delete its login first and fail at the provider. Only a login that was never
      // there makes that failure harmless.
      const nobody_was_signed_in = await this.reads_signed_out();
      try {
        return await this.run_sign_out(this.host.manifest.sign_out!);
      } catch (error) {
        if (error instanceof SignInEnvironmentRefused || error instanceof SavedLoginStays)
          throw error;
        if (nobody_was_signed_in) return 'confirmed';
        if (await this.reads_signed_out()) return 'unconfirmed';
        throw error;
      }
    });
  }
  private async reads_signed_out(): Promise<boolean> {
    try {
      const reading = await this.host.read_login(this.within(this.bounds.status_poll_seconds));
      return reading.status === 'unauthenticated';
    } catch {
      return false;
    }
  }
  private async run_sign_out(recipe: SignOutRecipe): Promise<'confirmed' | 'unconfirmed'> {
    const signal = this.within(this.bounds.sign_out_seconds);
    if (recipe.kind === 'remove_files') {
      const home = this.host.home;
      if (home === null) throw new Error('This agent has no home on this machine.');
      for (const path of recipe.paths) {
        const target = resolve(home, path);
        if (!path_is_within(home, target) || target === resolve(home))
          throw new Error(`${path} is not inside the agent's home.`);
        await rm(target, { force: true });
      }
      return 'confirmed';
    }
    if (recipe.kind === 'acp') {
      await with_acp(
        this.host,
        recipe.arguments,
        signal,
        () => this.stop_options,
        async (client, close) => {
          try {
            const initialized = await initialize(client, undefined, signal);
            if (!initialized.agentCapabilities?.auth?.logout)
              throw new Error(`This ${this.host.label} cannot sign out through ACP.`);
            await client.request('logout', {}, { signal });
          } finally {
            await close();
          }
        },
      );
      return 'confirmed';
    }
    if (recipe.kind === 'each_saved_login') return this.sign_out_each_login(recipe, signal);
    return this.run_sign_out_command(recipe, signal);
  }
  private async sign_out_each_login(
    recipe: Extract<SignOutRecipe, { kind: 'each_saved_login' }>,
    signal: AbortSignal,
  ): Promise<'confirmed' | 'unconfirmed'> {
    const run = (argv: readonly string[]) =>
      this.run_sign_out_command({ kind: 'command', arguments: argv }, signal);
    const saved_logins = () => this.host.saved_logins!(run_environment(this.host));
    try {
      await run(recipe.list_arguments);
    } catch (error) {
      if (!(error instanceof SignOutCommandFailed)) throw error;
      return run(recipe.older_arguments);
    }
    try {
      let failure: unknown;
      for (let tries = 0; tries < this.bounds.saved_login_tries; tries++)
        for (const login of saved_logins())
          try {
            await run(recipe.arguments.map((argument) => argument.replace('{login}', login)));
          } catch (error) {
            if (!(error instanceof SignOutCommandFailed)) throw error;
            failure = error;
          }
      if (saved_logins().length)
        throw failure ?? new Error(`${this.host.label} still has the login.`);
      return 'confirmed';
    } catch (error) {
      throw new SavedLoginStays(
        `Regular Staff could not sign ${this.host.label} out: ${reason(error)}`,
      );
    }
  }
  private async run_sign_out_command(
    recipe: Extract<SignOutRecipe, { kind: 'command' }>,
    signal: AbortSignal,
  ): Promise<'confirmed' | 'unconfirmed'> {
    const reader = new OutputReader({
      link: recipe.unconfirmed ?? /(?!)/,
      answers: recipe.answers,
    });
    const answering = new Answering();
    const run = await start_run(
      [this.host.executable(), ...expand_arguments(recipe.arguments, this.host.home)],
      recipe.terminal === true,
      this.host,
      run_environment(this.host),
      (text) => answering.queue(reader.add(text)),
    );
    answering.attach(run);
    try {
      const exit = await observe_promise(run.exit_code, signal);
      if (!exit.completed)
        throw new Error(`${this.host.label} did not finish signing out in time.`);
      if (exit.value !== 0)
        throw new SignOutCommandFailed(
          `${this.host.label} stopped with code ${exit.value} while signing out.`,
        );
      if (recipe.unconfirmed !== undefined) await observe_promise(run.output_ended, LAST_OUTPUT_MS);
      return reader.offer(true) === null ? 'confirmed' : 'unconfirmed';
    } finally {
      await run.stop(this.stop_options);
    }
  }
}
type Mutable =
  | 'session_id'
  | 'started_at'
  | 'deadline_at'
  | 'state'
  | 'detail'
  | 'account_label'
  | 'reaper'
  | 'observer';
