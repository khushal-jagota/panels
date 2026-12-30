/**
 * The join as the Mac app does it, from the app's own compiled code, against a local home.
 * native_app_join_rehearsal.ts runs these cases on a hosted Mac, with the real package and launchd.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { credential_path } from '../../credential_file.ts';
import { hash_archive } from '../../../environments/release/archive.ts';

interface AppView {
  readonly phase: string;
  readonly step: string | null;
  readonly problem: string | null;
}
interface OpenQuestion {
  readonly address: string;
  readonly home: string;
}
/** The parts of desktop/src/this_computer that these cases use. The desktop build has its own types. */
interface AppSetup {
  start(): Promise<AppView>;
  join(home: unknown): Promise<AppView>;
  stop(): Promise<void>;
}
interface AppQuestion {
  ask(address: string, new_home: boolean): Promise<boolean>;
  open(address: string): OpenQuestion | null;
  no(open: OpenQuestion): void;
  close(): void;
  forget(): void;
  machine(open: OpenQuestion): string | null;
  homeToJoin(open: OpenQuestion): unknown;
}

const RELEASE_FILES = 'https://github.com/regularstaff/regular-staff/releases/download/';
const MACHINE_NAME = 'Hosted Mac that the app joins';

/** GitHub's answers at the fixed addresses, for one package that this run built. */
export async function release_answers(archive: string, folder: string, revision: string) {
  const zip = join(folder, 'mac.zip');
  await promisify(execFile)('zip', ['-q', '-0', '-j', zip, archive]);
  const workflow = '.github/workflows/publish-typescript-release.yml';
  const digest = await hash_archive(archive);
  const file = { artifact_source: 'github-release', archive_sha256: digest };
  const publication = {
    ...file,
    artifact_id: 1,
    publication_run_id: 1,
    expires_at: null,
    manifest: { app_sha: revision },
    source_run: {
      repository: 'regularstaff/regular-staff',
      event: 'push',
      ref: 'refs/heads/main',
      workflow_path: workflow,
      workflow_ref: `regularstaff/regular-staff/${workflow}@refs/heads/main`,
      source_sha: revision,
      run_id: '1',
      run_attempt: '1',
    },
    mac: { ...file, artifact_id: 2 },
  };
  return async (url: string): Promise<Response> => {
    const store =
      'https://release-assets.githubusercontent.com/github-production-release-asset/1308911820/';
    if (url.startsWith(RELEASE_FILES)) return Response.redirect(url.replace(RELEASE_FILES, store));
    if (url === `${store}installation-files/${revision}.json`) return Response.json(publication);
    if (url === `${store}server-${revision}-1-1/mac.zip`) return new Response(readFileSync(zip));
    throw new Error(`The app asked for something else: ${url}`);
  };
}

export interface AppJoinOptions {
  /** The compiled desktop code. */
  readonly build: string;
  /** Where the app keeps its question, as in its own data folder. */
  readonly data: string;
  readonly origin: string;
  readonly answers: (url: string) => Promise<Response>;
  /** One request to the home, as its owner. */
  readonly ask_home: (path: string, init?: RequestInit) => Promise<Response>;
  /** The machines of the home with this name. */
  readonly machines: (name: string) => readonly string[];
  readonly is_present: (machine_id: string) => boolean;
  /** Whether the home can hear the machine. A home that hears nothing accepts no join. */
  readonly home_hears: (hears: boolean) => void;
  /** Whether the machine asked the home since it hears nothing. */
  readonly machine_was_refused: () => boolean;
  readonly job_is_loaded: () => Promise<boolean>;
  /** One scripted agent turn on this machine. */
  readonly agent_works: (machine_id: string) => Promise<void>;
  readonly paths: Record<'install' | 'supervisor' | 'app' | 'plist' | 'state', string>;
}

async function wait_until(what: string, ready: () => boolean | Promise<boolean>): Promise<void> {
  const signal = AbortSignal.timeout(120_000);
  while (!(await ready())) await pause(50, undefined, { signal }).catch(() => assert.fail(what));
}

/** Set HOME to the account's own folder first: the app reads it when its code loads. */
export function app_join(options: AppJoinOptions) {
  const require = createRequire(import.meta.url);
  const setup_code = require(join(options.build, 'this_computer/setup.js')) as {
    ThisMacSetup: new (host: object) => AppSetup;
    canJoinHome(): boolean;
  };
  const { ThisMacQuestion } = require(join(options.build, 'this_computer/question.js')) as {
    ThisMacQuestion: new (host: object) => AppQuestion;
  };
  const kept_file = join(options.data, 'this-mac-question.json');
  const views: AppView[] = [];
  const credentials: string[] = [];
  const stops: object[] = [];
  const setup = new setup_code.ThisMacSetup({
    localAddress: () => 'http://127.0.0.1:9',
    answers: async () => false,
    fetch: options.answers,
    changed: (view: AppView) => views.push(view),
  });
  /** A new object is what a new start of the app has. */
  const question = () =>
    new ThisMacQuestion({
      canJoin: setup_code.canJoinHome,
      read: () => (existsSync(kept_file) ? JSON.parse(readFileSync(kept_file, 'utf8')) : {}),
      write: (kept: unknown) => writeFileSync(kept_file, JSON.stringify(kept)),
      identity: async () => {
        const response = await options.ask_home('/api/server-link');
        return ((await response.json()) as { server_id: string }).server_id;
      },
      request: async (url: string, init?: RequestInit) => {
        const response = await options.ask_home(url.slice(options.origin.length), init);
        const answer = (await response.clone().json()) as { credential?: string };
        if (answer.credential) credentials.push(answer.credential);
        return response;
      },
      macName: () => MACHINE_NAME,
    });
  const open = () => {
    const found = question().open(options.origin);
    assert.ok(found, 'The question is not open');
    return found;
  };
  const join_now = () => setup.join(question().homeToJoin(open()));
  const own_paths = () => {
    const { install, app, plist, state } = options.paths;
    return [install, app, plist, state];
  };
  const one_machine = () => {
    const found = options.machines(MACHINE_NAME);
    assert.equal(found.length, 1, 'The home does not have exactly one machine for this Mac');
    assert.equal(question().machine(open()), found[0]);
    return found[0]!;
  };

  async function joined(): Promise<string> {
    const end = await join_now();
    assert.equal(end.phase, 'done', String(end.problem));
    const machine_id = one_machine();
    assert.equal(await options.job_is_loaded(), true);
    assert.equal(options.is_present(machine_id), true);
    return machine_id;
  }

  return {
    /** Each view that the app gave its page. */
    views,
    /** What each stop left, and the seconds until the join and its job ended. */
    stops,

    /** The join works, its credential stays private, and an agent works on this Mac. */
    async join() {
      assert.equal(await question().ask(options.origin, true), true);
      const machine_id = await joined();
      const last = credentials.at(-1);
      assert.match(last ?? '', /^[A-Za-z0-9_-]{43}$/);
      assert.ok(!JSON.stringify(views).includes(last!), 'The app shows the credential');
      assert.ok(!readFileSync(kept_file, 'utf8').includes(last!), 'The app keeps the credential');
      assert.ok((await readFile(credential_path(options.paths.state), 'utf8')).includes(last!));
      await options.agent_works(machine_id);
      return { steps: [...new Set(views.map((view) => view.step))], agent: 'answered' };
    },

    /** A stop leaves nothing on this Mac and one machine in the home, and a new try works. */
    async stopped_join() {
      assert.equal(await question().ask(options.origin, true), true);
      let machine_id: string | undefined;
      // The first stop meets the unpacking, and the second one a job that waits for the home.
      for (const [moment, reached] of [
        ['files', async () => existsSync(options.paths.supervisor)],
        ['job', async () => options.machine_was_refused() && (await options.job_is_loaded())],
      ] as const) {
        options.home_hears(false);
        const ends = join_now();
        const early = ends.then((end) => assert.fail(`It ended before the stop: ${end.problem}`));
        await Promise.race([wait_until(`The join did not reach: ${moment}`, reached), early]);
        void early.catch(() => {});
        const stopped_at = performance.now();
        const seconds = () => Math.round((performance.now() - stopped_at) / 100) / 10;
        let job_gone_after: number | null = null;
        const job_ends = wait_until('The job never ended', async () => {
          if (await options.job_is_loaded()) return false;
          job_gone_after = seconds();
          return true;
        }).catch(() => {});
        await setup.stop();
        const end = await ends;
        const join_ended_after = seconds();
        const stayed = own_paths().filter((path) => existsSync(path));
        await job_ends;
        stops.push({ moment, join_ended_after, job_gone_after, stayed });
        assert.deepEqual([end.phase, end.problem], ['failed', 'Setup stopped before it finished.']);
        assert.deepEqual(stayed, [], 'The stopped join left files');
        assert.notEqual(job_gone_after, null, 'The job never ended');
        machine_id ??= one_machine();
        assert.equal(one_machine(), machine_id);
      }
      options.home_hears(true);
      assert.equal(await joined(), machine_id);
      return { stops, then: 'joined as the same machine' };
    },

    /** The question waits for an answer, and goes away after a No and after a join. */
    async question() {
      assert.equal(await question().ask(options.origin, true), true);
      question().no(open());
      assert.equal(question().open(options.origin), null);
      assert.equal(await question().ask(options.origin, true), false, 'It asks again after a No');
      question().forget();

      assert.equal(await question().ask(options.origin, true), true);
      options.home_hears(false);
      const ends = join_now();
      await wait_until('The join made no folder', () => existsSync(options.paths.install));
      assert.equal(setup_code.canJoinHome(), false);
      open(); // A window that opens again in the join still finds its question.
      options.home_hears(true);
      const end = await ends;
      assert.equal(end.phase, 'done', String(end.problem));
      question().close(); // main.ts does this when the join ends.
      assert.equal(question().open(options.origin), null);
      assert.equal(await question().ask(options.origin, true), false, 'It asks a joined Mac');
      const home = await setup.start();
      assert.equal(home.phase, 'failed');
      assert.match(home.problem ?? '', /already does work for another Regular Staff home/);
      return { after_no: 'gone', after_join: 'gone', a_home_here: 'refused' };
    },
  };
}
