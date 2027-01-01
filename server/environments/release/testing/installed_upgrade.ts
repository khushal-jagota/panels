import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createDatabase, createReadAccess } from '../../../core/database/index.ts';
import { event_json } from '../../../conversation/record/data/tool_results.ts';
import { COMMAND_COMPACTION_START_DELAY_MS } from '../../../conversation/runtime/configuration.ts';
import { recorded_failure_detail } from '../../../conversation/logic/backend_events.ts';
import { chromium, type Page, type Request } from 'playwright';
import {
  check_large_conversation,
  archive_histories,
  prepare_histories,
  seed_active_histories,
  check_committed_views,
} from './large_conversation.ts';
import { finish_home_setup } from './finish_home_setup.ts';
import {
  add_as_a_person,
  check_file_beside,
  check_what_a_person_added,
  conversation_goes_on,
} from './what_a_person_added.ts';
import { overlap_installed_linux_trial } from './installed_linux_trial.ts';
import { can_repeat_retry, late_installer_start } from './installed_retry.ts';
import { installed_update_labels } from './installed_update_labels.ts';
import { published_mac_home_fault } from './mac_home_machine_fault.ts';
import { UPDATE_HEALTH_TIMEOUT_SECONDS } from '../../updates/configuration.ts';
import { healthy } from '../../updates/installer/health.ts';
import { HOME_HEALTH_TIMEOUT_SECONDS } from '../../../installation/configuration.ts';
import { HOME_MACHINE_ID } from '../../../execution_identity.ts';
import type { AgentProgramReport, MachineUpdateState } from '../../updates/view_contracts.d.ts';
import { smoke_file_turn, verify_smoke_history } from '../../../tools/smoke/steps.ts';
import { DEFAULT_BACKEND_PEER_REPLY } from '../../../tools/smoke/codex_peer.ts';
import { executor_link_socket_path } from '../../../core/http/executor_link.ts';
import { credential_path } from '../../../executor/credential_file.ts';
import { MACHINE_SERVICE_TRIAL_FILE } from '../../../executor/machine/configuration.ts';
import { mac_installation_paths } from '../../../executor/machine/platform.ts';
import { launchd_field } from '../../updates/darwin/logic/launchd.ts';
import { RELEASE_AGENTS } from '../agents.ts';

/** The local address of the home, in the service file of a joined machine. */
const HOME_ADDRESS = /\/[^"<]*\/data\/(?:link\/s|executor-link\/server)\.sock/;

interface Options {
  base: string;
  root: string;
  verify_home(phase: string, ticket: string, conversation: string, file: string): Promise<void>;
  port: number;
  service: string;
  machine_id: string;
  joined_state: string;
  /** An update can give the job a new name. */
  joined_label(): string;
  predecessor: string;
  verify_rollback?(): Promise<void>;
  /** The home can take a new name at the end of its update. */
  service_now(): string;
  /** An agent works on the computer of the home when the update begins. */
  before_update?(page: Page): Promise<void>;
  /** The home works at its place after the update. */
  after_update?(): Promise<void>;
}

async function wait_for(
  read: () => Promise<boolean>,
  description: string,
  poll_ms = 500,
  timeout_ms = 600_000,
) {
  const until = performance.now() + timeout_ms;
  while (performance.now() < until) {
    if (await read()) return;
    await delay(poll_ms);
  }
  throw new Error('Timed out ' + description);
}

const result_key = { conversation_id: 'qualification-result', sequence: 2 };
const tool_call_id = 'qualification-read';
const original_result = Buffer.from(
  JSON.stringify({
    tool_call_id,
    tool_call_status: 'completed',
    detail: 'Line "one" 🌱\r\nLine two\0'.repeat(512),
  }),
);

function seed_tool_result(path: string, source: string) {
  const db = createDatabase(path);
  try {
    db.write((tx) => {
      const { conversation_id, sequence } = result_key;
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,latest_sequence,created_at,machine_id)
         SELECT ?,backend_key,model,workspace_folder,access,?,created_at,machine_id FROM conversations WHERE conversation_id=?`,
        [conversation_id, sequence, source],
      );
      const start = JSON.stringify({
        tool_call_id,
        title: 'Read',
        tool_kind: 'execute',
        detail: 'Read lines',
      });
      const now = Math.floor(Date.now() / 1000);
      tx.run(
        `INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at)
         VALUES (?,1,'tool_call_started',?,?), (?,?,'tool_call_finished',?,?)`,
        [conversation_id, start, now, conversation_id, sequence, original_result.toString(), now],
      );
    });
  } finally {
    db.close();
  }
}

function check_tool_result(path: string, stage: 'rollback' | 'retry') {
  // Reopen the installed database after the installer replaces it.
  const db = createReadAccess(path);
  try {
    return db.read((sql) => {
      const key = [result_key.conversation_id, result_key.sequence];
      const row = sql.get<{ payload: Buffer }>(
        `SELECT CAST(payload AS BLOB) AS payload FROM conversation_events
         WHERE conversation_id=? AND sequence=? AND kind='tool_call_finished'`,
        key,
      );
      assert.ok(row, 'Missing finished tool result');
      if (stage === 'rollback') {
        assert.ok(row.payload.equals(original_result), 'Rollback changed the tool result bytes');
        return row.payload.length;
      }
      const result = sql.get<{ bytes: number }>(
        'SELECT length(compressed) AS bytes FROM conversation_tool_results WHERE conversation_id=? AND sequence=?',
        key,
      );
      if (!result) return;
      assert.ok(result.bytes > 0 && result.bytes + row.payload.length < original_result.length);
      const decoded = event_json(sql, result_key, 'tool_call_finished', row.payload.toString());
      assert.ok(
        Buffer.from(decoded).equals(original_result),
        'Retry changed the tool result bytes',
      );
      return result.bytes;
    });
  } finally {
    db.close();
  }
}

async function machine_service_snapshot(label: string) {
  const execute = promisify(execFile);
  if (process.platform === 'linux') {
    const { stdout } = await execute('/usr/bin/systemctl', [
      '--user',
      'show',
      label,
      '-p',
      'MainPID',
      '-p',
      'FragmentPath',
      '-p',
      'ExecStart',
    ]);
    const fields = new Map(
      stdout
        .trim()
        .split('\n')
        .map((line) => {
          const index = line.indexOf('=');
          return [line.slice(0, index), line.slice(index + 1)];
        }),
    );
    return {
      pid: Number(fields.get('MainPID')),
      definition: await readFile(fields.get('FragmentPath')!, 'utf8'),
      command: fields.get('ExecStart')!,
    };
  }
  const { stdout } = await execute('/bin/launchctl', [
    'print',
    'gui/' + process.getuid!() + '/' + label,
  ]);
  return {
    pid: Number(launchd_field(stdout, 'pid')),
    definition: await readFile(launchd_field(stdout, 'path')!, 'utf8'),
    command: stdout,
  };
}

async function claude_version(folder: string): Promise<string | null> {
  const program = join(folder, 'claude');
  try {
    return (await promisify(execFile)(program, ['--version'], { timeout: 30_000 })).stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function qualify_installed_upgrade(o: Options): Promise<void> {
  const url = `http://127.0.0.1:${o.port}`;
  const candidate = (await readFile(join(o.base, 'candidate.sha'), 'utf8')).trim();
  assert.notEqual(candidate, o.predecessor);
  const credential = await readFile(credential_path(o.joined_state));
  const read_status = async () => {
    try {
      const response = await fetch(url + '/api/updates', { signal: AbortSignal.timeout(3000) });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  };
  const installed = await read_status();
  assert.equal(installed?.app_sha, o.predecessor);
  const carried_claude = await claude_version(join(o.root, 'app', RELEASE_AGENTS, '.bin'));
  const labels = installed_update_labels(installed.card.experience.copy);
  const workspace = join(o.base, 'conversation-workspace');
  await mkdir(workspace, { mode: 0o700 });
  const missingMachine = await published_mac_home_fault(o.base, o.root, o.service, o.predecessor);
  // The predecessor can predate history, both before the update and after rollback.
  const history_path = async () =>
    (await stat(join(o.root, 'app/server/conversation/reads.ts')).then(
      () => true,
      () => false,
    ))
      ? '/history?limit=100'
      : '/events';
  const reply_stream = async () =>
    (await stat(join(o.root, 'app/server/live_updates/contracts.ts')).then(
      () => true,
      () => false,
    ))
      ? 'live_socket'
      : 'conversation_tail';
  const turn = async (
    after_rollback = false,
    worker_artifact?: 'before-update' | 'after-rollback',
  ) =>
    smoke_file_turn(
      url,
      {
        model: 'TEST',
        reply: DEFAULT_BACKEND_PEER_REPLY,
        workspace,
        after_rollback,
        worker_artifact,
        reply_stream: await reply_stream(),
        history_path: await history_path(),
        // The installed release can use the earlier upload address again after rollback.
        upload_route: await stat(
          join(o.root, 'app/server/conversation/video_uploads/routes.ts'),
        ).then(
          () => 'video-uploads' as const,
          () => 'attachment-uploads' as const,
        ),
      },
      o.machine_id,
    );
  const before = await turn(false, missingMachine ? 'before-update' : undefined);
  const prepared = await prepare_histories(url, o.machine_id);
  const verify = (phase: string) =>
    o.verify_home(phase, prepared.ticket.id, before.conversation_id, before.file_url);
  await verify('before');
  const database = join(o.root, 'data/planner.db');
  seed_tool_result(database, before.conversation_id);
  const first_job = o.joined_label();
  const services = () => [o.service_now() + '.service', o.joined_label()];
  await add_as_a_person(url, database, services());
  await promisify(execFile)('python3', [
    'server/environments/release/testing/configure_feed.py',
    o.base,
    (await readFile(join(o.base, 'feed/port'), 'utf8')).trim(),
    o.service,
    o.root,
  ]);
  await wait_for(
    async () => (await read_status())?.available?.app_sha === candidate,
    'waiting for predecessor discovery',
  );
  const readJournal = async () =>
    JSON.parse(await readFile(join(o.root, 'data/update-attempt.json'), 'utf8'));
  // The previous release only. The updated home must not open in the setup again.
  await finish_home_setup(url);
  const browser = await chromium.launch();
  const qualify_service = process.env.QUALIFY_MACHINE_SERVICE === '1';
  const { joined_label } = o;
  const joined_updates = join(o.joined_state, 'updates');
  const ready = join(joined_updates, 'ready');
  const retained_ready = ready + '.qualification';
  let readiness_blocked = false;
  let phase = 'installing and rolling back';
  const retryRequests: Request[] = [];
  const lateStarts: {
    press: number;
    attempt_id: string;
    detail: string;
    registered_at: string;
    failed_at: string;
  }[] = [];
  let retryClicked = false;
  try {
    const page = await browser.newPage();
    await page.goto(url);
    const fault = createServer((_request, response) => {
      response.writeHead(503, { Connection: 'close' });
      response.end();
    });
    let failedAttemptId: string;
    let refusedHealth: { ready: false; error: string } | undefined;
    try {
      await missingMachine?.stop();
      const started = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/api/updates/install',
      );
      await page
        .locator('[data-shell-status]')
        .getByRole('button', { name: labels.install, exact: true })
        .click();
      const confirm = page.getByRole('dialog').getByRole('button', { name: 'Update', exact: true });
      if (
        (await Promise.race([
          confirm.waitFor().then(() => 'dialog'),
          started.then(() => 'started'),
        ])) === 'dialog'
      )
        await confirm.click();
      const accepted = await started;
      assert.equal(accepted.ok(), true, await accepted.text());
      const firstAttempt = (await accepted.json()).attempt;
      assert.equal(firstAttempt.to_sha, candidate);
      failedAttemptId = firstAttempt.attempt_id;
      assert.ok(failedAttemptId);
      const activeFaultAttempt = async () => {
        const attempt = await readJournal();
        assert.equal(attempt.attempt_id, failedAttemptId);
        assert.equal(attempt.to_sha, candidate);
        assert.ok(
          attempt.state !== 'failed' && attempt.state !== 'done' && !attempt.steps?.rollback_failed,
          'Installer ended during fault injection: ' +
            (recorded_failure_detail(attempt.detail) ?? attempt.state),
        );
        return attempt;
      };
      if (missingMachine) {
        await wait_for(async () => {
          const attempt = await activeFaultAttempt();
          if (!attempt.steps?.app_swapped) return false;
          const response = await fetch(url + '/api/health?expected_sha=' + candidate, {
            signal: AbortSignal.timeout(1_000),
          }).catch(() => null);
          if (!response) return false;
          const health = await response.json();
          assert.ok(!response.ok, 'Candidate reported ready without its enrolled home machine');
          if (
            response.status !== 503 ||
            health.ready !== false ||
            health.error !== 'Waiting for the enrolled home machine'
          )
            return false;
          refusedHealth = { ready: false, error: health.error };
          return true;
        }, 'waiting for the candidate to report its missing enrolled home machine');
      } else
        await wait_for(
          async () => {
            await activeFaultAttempt();
            return new Promise<boolean>((done, reject) => {
              const listening = () => {
                fault.off('error', busy);
                done(true);
              };
              const busy = (error: NodeJS.ErrnoException) => {
                fault.off('listening', listening);
                if (error.code === 'EADDRINUSE') done(false);
                else reject(error);
              };
              fault.once('error', busy);
              fault.once('listening', listening);
              fault.listen(o.port, '127.0.0.1');
            });
          },
          'injecting failure on candidate bind',
          20,
        );
      await wait_for(
        async () => {
          const attempt = await activeFaultAttempt();
          if (!attempt.steps?.rollback_service_stopped) return false;
          assert.ok(
            attempt.steps.app_swapped,
            'The failing transaction must have selected the candidate',
          );
          return true;
        },
        'waiting for the installer to stop the failed candidate',
        20,
      );
    } finally {
      await missingMachine?.restore();
      if (fault.listening) await new Promise<void>((done) => fault.close(() => done()));
    }
    const rollbackEvidence = join(o.base, 'evidence/rollback.json');
    await wait_for(async () => {
      const attempt = await readJournal();
      assert.equal(attempt.attempt_id, failedAttemptId);
      assert.equal(attempt.from_sha, o.predecessor);
      assert.equal(attempt.to_sha, candidate);
      if (attempt.state === 'failed' || attempt.steps?.rollback_failed) {
        const detail = recorded_failure_detail(attempt.detail);
        const backup_present = typeof attempt.backup === 'string' && attempt.backup.length > 0;
        const status = await read_status();
        await writeFile(
          rollbackEvidence,
          JSON.stringify(
            {
              fault: missingMachine ? 'home machine offline' : 'candidate port occupied',
              app_swapped: attempt.steps?.app_swapped ?? null,
              rollback_app_restored: attempt.steps?.rollback_app_restored ?? null,
              candidate_health_503: refusedHealth,
              runtime: status?.app_sha ?? null,
              attempt_id: failedAttemptId,
              outcome: attempt.state,
              refused_candidate: candidate,
              detail,
              snapshot_required: attempt.snapshot_required,
              backup_present,
              rollback_database_restored: attempt.steps?.rollback_database_restored ?? null,
              rollback_healthy: attempt.steps?.rollback_healthy ?? null,
              rollback_failed: attempt.steps?.rollback_failed ?? null,
              enrolled_machine: o.machine_id,
              preserved_file: before.file_url,
              preserved_attachment: before.stored_file_id,
            },
            null,
            2,
          ),
        );
        assert.ok(
          !attempt.steps?.rollback_failed &&
            attempt.steps?.rollback_app_restored &&
            attempt.steps?.rollback_healthy,
          'Installer did not recover the predecessor: ' + detail,
        );
        assert.ok(!attempt.snapshot_required || backup_present, 'Required snapshot missing');
        assert.ok(
          !backup_present || attempt.steps.rollback_database_restored,
          'Installer did not restore the database snapshot',
        );
        return status?.app_sha === o.predecessor && status.attempt?.attempt_id === failedAttemptId;
      }
      return false;
    }, 'waiting for the terminal rollback journal and restored predecessor');
    if (missingMachine)
      await wait_for(missingMachine.reconnected, 'waiting for the restored home machine lease');
    await o.verify_rollback?.();
    assert.deepEqual(await readFile(credential_path(o.joined_state)), credential);
    const preserved = { ...before, model: 'TEST' };
    await verify('rollback');
    await check_what_a_person_added(url, services(), false);
    const restored_bytes = check_tool_result(database, 'rollback');
    await verify_smoke_history(url, preserved, await history_path());
    const recovered = await turn(true, missingMachine ? 'after-rollback' : undefined);
    const expectedBuild = JSON.parse(await readFile(join(o.base, 'feed/publication.json'), 'utf8'))
      .parts.machines[process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x86_64'].build_id;
    assert.match(expectedBuild, /^[a-f0-9]{64}$/);
    const rolledBackAttempt = failedAttemptId;
    phase = 'checking the rollback dialog';
    const retryReadinessStarted = performance.now();
    await page.goto(url);
    const recoveryDialog = page.getByRole('dialog', { name: labels.dialog, exact: true });
    await recoveryDialog.getByRole('heading', { name: labels.heading, exact: true }).waitFor();
    await page.screenshot({
      path: join(o.base, 'evidence/update-rolled-back.png'),
      animations: 'disabled',
    });
    phase = 'seeding conversation events before the upgrade';
    const histories = await seed_active_histories(
      o.root,
      prepared,
      recovered.conversation_id,
      o.machine_id,
      workspace,
    );
    const afterSeed = await read_status();
    const retryWaitStarted = performance.now();
    phase = 'waiting for the restored server to offer Retry';
    await wait_for(async () => {
      const status = await read_status();
      return (
        status?.app_sha === o.predecessor &&
        status.attempt?.attempt_id === rolledBackAttempt &&
        status.attempt.state === 'failed' &&
        status.available?.app_sha === candidate &&
        status.writes_admitted !== false &&
        status.allowed_actions.includes('retry')
      );
    }, 'waiting for the restored server to offer Retry for the rolled-back attempt');
    const retryReady = performance.now();
    phase = 'waiting for Try again in the rollback dialog';
    const retryButton = recoveryDialog.getByRole('button', { name: 'Try again', exact: true });
    await retryButton.waitFor();
    await page.screenshot({
      path: join(o.base, 'evidence/update-retry-ready.png'),
      animations: 'disabled',
    });
    const predecessor_service = qualify_service
      ? await machine_service_snapshot(joined_label())
      : null;
    if (predecessor_service) {
      assert.ok(predecessor_service.pid > 0);
      await mkdir(ready, { recursive: true });
      await rename(ready, retained_ready);
      readiness_blocked = true;
      await writeFile(ready, 'Withhold joined machine trial confirmation.\n', { flag: 'wx' });
    }
    phase = 'clicking Try again and awaiting its POST response';
    const recordRetry = (request: Request) => {
      if (
        request.method() === 'POST' &&
        /^\/api\/updates\/attempts\/[^/]+\/retry$/.test(new URL(request.url()).pathname)
      )
        retryRequests.push(request);
    };
    page.on('request', recordRetry);
    let presses = 0;
    let retryStarted = 0;
    const pressRetry = async (id: string) => {
      const retryPath = `/api/updates/attempts/${encodeURIComponent(id)}/retry`;
      presses++;
      retryStarted = performance.now();
      const [retryResponse] = await Promise.all([
        page.waitForResponse(
          (response) =>
            retryRequests.includes(response.request()) &&
            new URL(response.url()).pathname === retryPath,
        ),
        retryButton.click().then(() => {
          retryClicked = true;
        }),
      ]);
      assert.ok(retryResponse.ok(), await retryResponse.text());
      assert.equal(retryRequests.length, presses, 'Expected one server Retry POST per press');
      const next = (await retryResponse.json()).attempt.attempt_id;
      assert.ok(next && next !== id, 'Retry must start a new attempt');
      await writeFile(
        join(o.base, 'evidence/update-retry.json'),
        JSON.stringify(
          {
            rolled_back_attempt: rolledBackAttempt,
            after_seed: {
              allowed_actions: afterSeed?.allowed_actions,
              available: afterSeed?.available?.app_sha ?? null,
              writes_admitted: afterSeed?.writes_admitted,
            },
            ready_after_rollback_dialog_ms: Math.round(retryReady - retryReadinessStarted),
            wait_after_seed_ms: Math.round(retryReady - retryWaitStarted),
            request_paths: retryRequests.map((request) => new URL(request.url()).pathname),
            response_status: retryResponse.status(),
            late_starts: lateStarts,
          },
          null,
          2,
        ),
      );
      return next;
    };
    await o.before_update?.(page);
    let retryAttempt = await pressRetry(rolledBackAttempt);
    phase = 'checking the release feed, home and enrolled machines';
    const enrolled = [HOME_MACHINE_ID, o.machine_id];
    let trialTiming;
    let machine_service_evidence:
      | {
          predecessor_pid: number;
          rejected_candidate_pid: number;
          restored_pid: number;
          restored_turn: string;
        }
      | undefined;
    let overlap: Awaited<ReturnType<typeof overlap_installed_linux_trial>> | undefined;
    let candidate_trial: Awaited<ReturnType<typeof machine_service_snapshot>> | undefined;
    let first_views: Awaited<ReturnType<typeof check_committed_views>> | undefined;
    await wait_for(async () => {
      const journal = await readJournal();
      // The Linux overlap trial writes a newer request for the same installed bytes.
      assert.equal(
        journal.attempt_id,
        overlap?.newer_attempt ?? retryAttempt,
        'Unexpected retry attempt',
      );
      if (journal.state === 'failed' || journal.steps?.rollback_failed) {
        if (
          journal.state === 'failed' &&
          journal.from_sha === o.predecessor &&
          journal.to_sha === candidate &&
          journal.steps?.coordinator_registered &&
          !journal.steps.installer_started &&
          !journal.steps.rollback_failed &&
          late_installer_start(process.platform, journal.detail)
        ) {
          const late = {
            press: presses,
            attempt_id: retryAttempt,
            detail: journal.detail,
            registered_at: journal.steps.coordinator_registered,
            failed_at: journal.updated_at,
          };
          lateStarts.push(late);
          console.warn('Late Mac installer start', JSON.stringify(late));
          if (
            await can_repeat_retry(
              presses,
              late,
              o.predecessor,
              candidate,
              await read_status(),
              () =>
                healthy(
                  url + '/api/health',
                  o.predecessor,
                  0,
                  new AbortController().signal,
                  process.env,
                  true,
                ),
            )
          ) {
            await page.reload();
            retryAttempt = await pressRetry(retryAttempt);
            return false;
          }
        }
        throw new Error('Installer retry failed: ' + recorded_failure_detail(journal.detail));
      }
      if (journal.state === 'done' && !first_views) {
        const started = Date.parse(journal.steps.service_started);
        const healthy = Date.parse(journal.steps.healthy);
        assert.ok(Number.isFinite(started) && healthy >= started);
        trialTiming = {
          press_to_commit_seconds: (performance.now() - retryStarted) / 1000,
          service_started_to_healthy_seconds: (healthy - started) / 1000,
          health_deadline_seconds: UPDATE_HEALTH_TIMEOUT_SECONDS,
        };
        first_views = await check_committed_views(url, histories);
      }
      const status = await read_status();
      if (status?.attempt?.attempt_id !== journal.attempt_id) return false;
      // A failure can land between the journal read and the status request.
      if (status.attempt.state === 'failed') {
        if (late_installer_start(process.platform, status.attempt.detail)) return false;
        throw new Error(recorded_failure_detail(status.attempt.detail) ?? 'Installer retry failed');
      }
      if (predecessor_service && !machine_service_evidence) {
        const joined = status?.machines.find(
          (m: MachineUpdateState) => m.machine_id === o.machine_id,
        );
        if (joined?.state !== 'failed' || !joined.present || !joined.can_retry) {
          const running = await machine_service_snapshot(joined_label()).catch(() => null);
          if (
            running &&
            running.pid > 0 &&
            running.command.includes('updates/releases/' + candidate)
          )
            candidate_trial = running;
          return false;
        }
        // The home waited for this trial, and moves now.
        await o.after_update?.();
        await wait_for(
          async () =>
            readFile(join(joined_updates, MACHINE_SERVICE_TRIAL_FILE)).then(
              () => false,
              (error) => {
                if (error.code === 'ENOENT') return true;
                throw error;
              },
            ),
          'waiting for the failed machine service trial to settle',
        );
        const restored = await machine_service_snapshot(joined_label());
        assert.ok(candidate_trial, 'The replacement machine service never started');
        const [now, before] = [restored, predecessor_service].map(({ definition }) =>
          definition.replace(HOME_ADDRESS, 'THE HOME'),
        );
        assert.equal(now, before);
        // The home moved in the meantime, and gave this machine its new address.
        const address = restored.definition.match(HOME_ADDRESS)?.[0];
        if (o.after_update)
          assert.equal(
            address,
            // A home that went back has its first address again. On a Mac the job file gets the new one
            // in the update of the machine, and its saved file has it already.
            process.platform === 'linux' && (await lstat(o.root)).isSymbolicLink()
              ? executor_link_socket_path(join(await realpath(o.root), 'data/db'))
              : predecessor_service.definition.match(HOME_ADDRESS)?.[0],
          );
        if (process.platform === 'linux') await check_file_beside(joined_label(), false);
        assert.ok(restored.pid > 0 && restored.pid !== candidate_trial.pid);
        await o.verify_rollback?.();
        const restored_turn = await turn(true);
        assert.deepEqual(await readFile(credential_path(o.joined_state)), credential);
        await rm(ready);
        await rename(retained_ready, ready);
        readiness_blocked = false;
        const retry_machine = async () => {
          const retried = await fetch(
            url +
              '/api/updates/attempts/' +
              encodeURIComponent(joined.attempt_id) +
              '/machines/' +
              encodeURIComponent(o.machine_id) +
              '/retry',
            { method: 'POST' },
          );
          assert.ok(retried.ok, await retried.clone().text());
          const { machine } = await retried.json();
          assert.ok(machine.request_id);
          return machine.request_id as string;
        };
        if (process.platform === 'linux') {
          phase = 'restarting the installed home during the joined Linux service trial';
          overlap = await overlap_installed_linux_trial({
            base: o.base,
            root: o.root,
            home_service: o.service_now(),
            machine_service: joined_label(),
            machine_id: o.machine_id,
            joined_updates,
            retry: retry_machine,
          });
        } else await retry_machine();
        machine_service_evidence = {
          predecessor_pid: predecessor_service.pid,
          rejected_candidate_pid: candidate_trial.pid,
          restored_pid: restored.pid,
          restored_turn: restored_turn.conversation_id,
        };
        return false;
      }
      return (
        status?.app_sha === candidate &&
        status.attempt?.state === 'done' &&
        status.attempt.to_sha === candidate &&
        status.state === 'up_to_date' &&
        enrolled.every((id) =>
          status.machines.some(
            (m: MachineUpdateState) =>
              m.machine_id === id &&
              m.present &&
              m.state === 'current' &&
              m.build_id === expectedBuild,
          ),
        )
      );
    }, 'waiting for the checked release and both enrolled machines to run the committed candidate');
    await o.after_update?.();
    assert.deepEqual(await readFile(credential_path(o.joined_state)), credential);
    assert.equal(retryRequests.length, presses, 'Expected one server Retry POST per press');
    page.off('request', recordRetry);
    if (machine_service_evidence) {
      const home_label =
        o.service_now() + (process.platform === 'linux' ? '.machine.service' : '.machine');
      for (const label of [joined_label(), home_label]) {
        const service = await machine_service_snapshot(label);
        assert.ok(service.pid > 0);
        assert.ok(service.command.includes('updates/releases/' + candidate));
        if (o.after_update && label !== home_label && (await lstat(o.root)).isSymbolicLink())
          assert.equal(
            service.definition.match(HOME_ADDRESS)?.[0],
            executor_link_socket_path(join(await realpath(o.root), 'data/db')),
          );
        // A planned stop of a joined machine stays stopped. The home restarts its own machine.
        const joined = label !== home_label;
        assert.match(
          service.definition,
          process.platform === 'linux'
            ? joined
              ? /^Restart=on-failure$/m
              : /^Restart=always$/m
            : joined
              ? /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/
              : /<key>KeepAlive<\/key>\s*<true\/>/,
        );
      }
      await writeFile(
        join(o.base, 'evidence/machine-service.json'),
        JSON.stringify(machine_service_evidence, null, 2),
      );
    }
    const requesters = join(o.base, 'evidence/mac-worker-requesters.jsonl');
    const check_requester = !!machine_service_evidence && process.platform === 'darwin';
    if (check_requester) await rm(requesters, { force: true });
    const after = await turn();
    if (overlap) {
      const selected = JSON.parse(await readFile(join(joined_updates, 'selection.json'), 'utf8'));
      assert.equal(selected.request_id, overlap.request_id);
      assert.equal(selected.application_revision, overlap.revision);
      const status = await read_status();
      assert.equal(status?.attempt.attempt_id, overlap.newer_attempt);
      const updated = status?.machines.find(
        (m: MachineUpdateState) => m.machine_id === o.machine_id,
      );
      assert.equal(updated?.request_id, overlap.newer_request);
      assert.equal(updated?.state, 'current');
      await writeFile(
        join(o.base, 'evidence/machine-trial-overlap.json'),
        JSON.stringify(
          { ...overlap, selected_request: selected.request_id, later_turn: after.conversation_id },
          null,
          2,
        ),
      );
    }

    if (check_requester) {
      const launcher = mac_installation_paths(process.env.HOME!).app_executable;
      const observed = (await readFile(requesters, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      assert.ok(
        observed.some((requester) => requester.executable === launcher),
        'The installed signed Mac app did not start the qualified Worker',
      );
    }
    assert.notEqual(before.conversation_id, after.conversation_id);
    if (carried_claude !== null)
      assert.equal(
        await claude_version(
          join(homedir(), '.local/share/regular-staff-agents/backends/claude/current/bin'),
        ),
        carried_claude,
        'The account must keep the Claude Code that the predecessor carried',
      );
    await verify('after');
    await verify_smoke_history(url, preserved, await history_path());
    await check_what_a_person_added(
      url,
      services(),
      true,
      [first_job, o.service + '.service'].filter((job) => !services().includes(job)),
    );
    await conversation_goes_on(url, before.conversation_id, DEFAULT_BACKEND_PEER_REPLY);
    const home_setup = await fetch(url + '/api/home-setup', {
      signal: AbortSignal.timeout(10_000),
    });
    assert.deepEqual(
      await home_setup.json(),
      { unfinished_step: null },
      'The updated home must not open in the setup',
    );
    // Dismissing a progress report does not dismiss the final results.
    phase = 'waiting for the final agent program reports';
    await wait_for(async () => {
      const status = await read_status();
      return (
        status?.app_sha === candidate &&
        !status.agent_programs?.some((m: AgentProgramReport) => m.state !== 'done')
      );
    }, phase);
    phase = 'reopening the update screen';
    const rail = page.getByRole('region', { name: 'Workspace', exact: true });
    const reopen = async (alreadyQuiet = false) => {
      // Read the settled status after the reload. A status poll from the old page can answer
      // during the reload, and its body is gone once the navigation discards that page.
      await page.reload();
      const response = await fetch(url + '/api/updates', { signal: AbortSignal.timeout(10_000) });
      assert.ok(response.ok, `Update status returned HTTP ${response.status}`);
      const settled = await response.json();
      assert.equal(settled.app_sha, candidate);
      assert.equal(settled.state, 'up_to_date');
      assert.equal(settled.attempt?.to_sha, candidate);
      assert.ok(Date.parse(settled.attempt.completed_at), 'Expected the saved completion time');
      const slot = rail.locator(
        `[data-shell-status][data-update-attempt="${settled.attempt.attempt_id}"]`,
      );
      await slot.waitFor({ state: 'attached' });
      // A setup step or the tip about pictures can stand here when no update card does.
      const cards = slot.locator('.status-card:not([data-kind="step"], [data-picture="point"])');
      if (alreadyQuiet) assert.equal(await cards.count(), 0);
      assert.equal(
        await slot.getByText('This update stops active work', { exact: false }).count(),
        0,
      );
      // These reports stay until dismissed. Neither can hide a stale update on the second load.
      if (!alreadyQuiet) {
        // The move of the home went back, and its card comes first.
        if (settled.kept_folder)
          await slot.locator('[data-status-state="kept-folder"] button.dismiss').click();
        if (
          settled.agent_programs?.some((m: AgentProgramReport) =>
            m.programs.some((p) => p.state === 'failed'),
          )
        ) {
          await slot.locator('[data-status-state="agent-programs"] button.dismiss').click();
        }
        if (settled.release_page?.waits) {
          const [seen] = await Promise.all([
            page.waitForResponse(
              (r) =>
                r.request().method() === 'POST' &&
                new URL(r.url()).pathname ===
                  `/api/updates/attempts/${settled.attempt.attempt_id}/release-page-seen`,
            ),
            slot.locator('[data-status-state="what-has-changed"] button.dismiss').click(),
          ]);
          assert.ok(seen.ok(), 'The home did not save the release page dismissal');
        }
      }
      await cards.waitFor({ state: 'detached' });
    };
    await reopen();
    await reopen(true);
    await rail.screenshot({
      path: join(o.base, 'evidence/sidebar-after-update.png'),
      animations: 'disabled',
    });
    await page.screenshot({
      path: join(o.base, 'evidence/update-complete.png'),
      animations: 'disabled',
    });
    let originalStart:
      | { entry: string; feed_entry: string; running_sha: string; conversation_id: string }
      | undefined;
    if (process.platform === 'linux') {
      phase = 'restoring the original Linux service';
      await promisify(execFile)('python3', [
        'server/environments/release/testing/configure_feed.py',
        o.base,
        '--restore',
        o.service_now(),
        // The new service file has the new folder.
        await realpath(o.root),
      ]);
      assert.ok(
        await healthy(
          url + '/api/health',
          candidate,
          HOME_HEALTH_TIMEOUT_SECONDS,
          new AbortController().signal,
          process.env,
          true,
        ),
        'Original installed Linux launcher did not start the ready candidate',
      );
      const restarted = await turn();
      originalStart = {
        entry: 'app/bin/panels-launcher serve',
        feed_entry: 'app/bin/panels serve',
        running_sha: candidate,
        conversation_id: restarted.conversation_id,
      };
    }
    phase = 'opening active conversations and receiving their new messages';
    assert.ok(first_views);
    const large_conversations = [];
    for (const history of histories)
      large_conversations.push(await check_large_conversation(page, url, o.root, history));
    let compressed_bytes: number | undefined;
    // A manual replay can target two builds from before result compression.
    if (
      candidate === process.env.GITHUB_SHA ||
      existsSync(join(o.root, 'app/server/conversation/record/data/tool_results.ts'))
    ) {
      phase = 'checking the inherited tool result after background compression';
      await wait_for(
        async () => {
          compressed_bytes = check_tool_result(database, 'retry');
          return compressed_bytes !== undefined;
        },
        phase,
        1000,
        COMMAND_COMPACTION_START_DELAY_MS + 600_000,
      );
    }
    await writeFile(
      join(o.base, 'evidence/upgrade.json'),
      JSON.stringify(
        {
          predecessor: o.predecessor,
          candidate,
          machine_id: o.machine_id,
          reported_build: expectedBuild,
          kept_claude: carried_claude,
          baseline_file_check: missingMachine
            ? 'joined text turn and Worker-written Ticket artifact'
            : 'file attachment delivered to the joined agent',
          preserved_file: before.file_url,
          candidate_agent_attachment: after.stored_file_id,
          conversations: [before.conversation_id, after.conversation_id],
          rollback_sha: o.predecessor,
          restored_home_machine: missingMachine?.label,
          recovered_conversation: recovered.conversation_id,
          original_linux_start: originalStart,
          trial_timing: trialTiming,
          late_starts: lateStarts,
          first_views,
          archive_histories,
          large_conversations,
          tool_result: { original_bytes: original_result.length, restored_bytes, compressed_bytes },
          publication: JSON.parse(await readFile(join(o.base, 'feed/publication.json'), 'utf8')),
        },
        null,
        2,
      ),
    );
  } catch (error) {
    const page = browser.contexts()[0]?.pages()[0];
    const status = await read_status();
    const cards = await page
      ?.locator('[data-shell-status]:visible')
      .allInnerTexts()
      .catch(() => []);
    const recoveryDialogs = await page
      ?.locator('[data-update-cover][data-update-phase="failed"]:visible')
      .allInnerTexts()
      .catch(() => []);
    const journal = await readJournal().catch(() => null);
    const evidence = {
      phase,
      error: String(error),
      retry_clicked: retryClicked,
      late_starts: lateStarts,
      retry_requests: retryRequests.map((request) => ({
        path: new URL(request.url()).pathname,
        failure: request.failure()?.errorText ?? null,
      })),
      journal: journal && {
        attempt_id: journal.attempt_id,
        from_sha: journal.from_sha,
        to_sha: journal.to_sha,
        state: journal.state,
        steps: Object.keys(journal.steps ?? {}),
        detail: recorded_failure_detail(journal.detail),
      },
      card_text: cards?.map(recorded_failure_detail),
      recovery_dialog_text: recoveryDialogs?.map(recorded_failure_detail),
      app_sha: status?.app_sha,
      state: status?.state,
      available: status?.available?.app_sha ?? null,
      allowed_actions: status?.allowed_actions,
      writes_admitted: status?.writes_admitted,
      attempt: status?.attempt && {
        state: status.attempt.state,
        target: status.attempt.to_sha,
        detail: recorded_failure_detail(status.attempt.detail),
      },
      machines: status?.machines?.map(
        ({
          machine_id,
          state,
          present,
          build_id,
          target_build_id,
          detail,
        }: MachineUpdateState) => ({
          machine_id,
          state,
          present,
          build_id,
          target_build_id,
          detail: recorded_failure_detail(detail),
        }),
      ),
    };
    await Promise.allSettled([
      writeFile(join(o.base, 'evidence/update-failure.json'), JSON.stringify(evidence, null, 2)),
      page?.screenshot({
        path: join(o.base, 'evidence/update-failure.png'),
        animations: 'disabled',
        timeout: 5_000,
      }),
    ]);
    throw error;
  } finally {
    if (readiness_blocked) {
      await rm(ready, { force: true });
      await rename(retained_ready, ready);
    }
    await browser.close();
  }
}
