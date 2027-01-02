import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { HOME_MACHINE_ID } from '../../../execution_identity.ts';
import { mac_installation_paths } from '../../../executor/machine/platform.ts';
import { INSTALLED_NAMES } from '../../../installation/names.ts';
import { DEFAULT_BACKEND_PEER_REPLY } from '../../../tools/smoke/codex_peer.ts';
import { smoke_file_turn } from '../../../tools/smoke/steps.ts';
import { launchd_field } from '../../updates/darwin/logic/launchd.ts';
import type { UpdateStatusView } from '../../updates/view_contracts.d.ts';
import { public_mac_contacts } from './public_mac_contacts.ts';
import { finish_home_setup } from './finish_home_setup.ts';
import { installed_mac_launcher } from './installed_mac_launcher.ts';
import { installed_update_labels } from './installed_update_labels.ts';
import { machine_service_snapshot, press_update, wait_for } from './installed_upgrade.ts';

export async function public_mac_update(o: {
  base: string;
  root: string;
  port: number;
  service: string;
  machine_id: string;
  installed: () => ReturnType<typeof mac_installation_paths>;
}) {
  const { base, root, service, machine_id } = o;
  const url = 'http://127.0.0.1:' + o.port;
  const evidence = join(base, 'evidence');
  const inputs = JSON.parse(await readFile(join(evidence, 'qualification-inputs.json'), 'utf8'));
  const { sha: target } = inputs.candidate;
  const publication = JSON.parse(await readFile(join(base, 'feed/publication.json'), 'utf8'));
  const build = publication.parts.machines['darwin-arm64'].build_id;
  const previous = JSON.parse(
    await readFile(join(base, 'build/machine/mac-runtime-publication.json'), 'utf8'),
  ).build_id;
  const original = o.installed();
  const workspace = join(base, 'conversation-workspace');
  await mkdir(workspace, { mode: 0o700 });
  const turn = async (after_rollback = false) => {
    const { conversation_id, file_url } = await smoke_file_turn(
      url,
      {
        workspace,
        model: 'TEST',
        reply: DEFAULT_BACKEND_PEER_REPLY,
        after_rollback,
        history_path: existsSync(join(root, 'app/server/conversation/reads.ts'))
          ? '/history?limit=100'
          : '/events',
        reply_stream: existsSync(join(root, 'app/server/live_updates/contracts.ts'))
          ? 'live_socket'
          : 'conversation_tail',
        upload_route: existsSync(join(root, 'app/server/conversation/video_uploads/routes.ts'))
          ? 'video-uploads'
          : 'attachment-uploads',
      },
      machine_id,
    );
    return { machine_id, conversation_id, file_url };
  };
  const status = async (): Promise<UpdateStatusView | null> => {
    const response = await fetch(url + '/api/updates', { signal: AbortSignal.timeout(3000) }).catch(
      () => null,
    );
    return response?.ok ? response.json() : null;
  };
  const report: Record<string, unknown> = {};
  const save = async (phase: string) => {
    console.log(phase);
    report.phase = phase;
    await writeFile(join(evidence, 'public-update.json'), JSON.stringify(report, null, 2));
  };
  await save('Verify the installed public launcher');
  const launcher = await installed_mac_launcher(base, o.installed);
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await save('Offer the published update');
    await promisify(execFile)('python3', [
      'server/environments/release/testing/configure_feed.py',
      base,
      (await readFile(join(base, 'feed/port'), 'utf8')).trim(),
      service,
      root,
    ]);
    await wait_for(
      async () => (await status())?.available?.app_sha === target,
      'for public update discovery',
    );
    await finish_home_setup(url);
    const before = await status();
    assert.ok(before?.card.experience);
    assert.equal(before.app_sha, inputs.predecessor.sha);
    assert.ok(
      before.machines.some(
        (m) => m.machine_id === machine_id && m.build_id === previous && m.present,
      ),
    );
    const jobs = async (home: string, joined: string) =>
      Promise.all(
        [home, home + '.machine', joined].map(async (label) => {
          const { command, pid } = await machine_service_snapshot(label);
          assert.ok(pid > 0, label);
          return { label, pid, program: launchd_field(command, 'program'), command };
        }),
      );
    const first = await jobs(service, original.job);
    const summary = ({ label, pid, program }: (typeof first)[number]) => ({ label, pid, program });
    report.before = first.map(summary);
    report.start_folders = {
      home: root,
      state: original.state,
      program: original.install,
      app: original.app,
    };
    report.previous_build = previous;
    report.target_build = build;
    await save('Prove the old machine works');
    report.before_work = await turn();
    await save('Check Contacts access for the signed Messages helper');
    const contacts = await public_mac_contacts(url, machine_id, original, true);
    report.contacts_before = contacts;
    await page.goto(url);
    await save('Check the unchanged joined app and press Update');
    await launcher.verify_unchanged();
    const attempt = await press_update(
      page,
      installed_update_labels(before.card.experience.copy).install,
      target,
    );
    await save('Wait for the home and both machines');
    await wait_for(async () => {
      const now = await status();
      if (!now?.attempt || now.attempt.attempt_id !== attempt.attempt_id) return false;
      const failed = now.machines.find((m) => m.state === 'failed');
      if (now.attempt.state === 'failed' || failed)
        throw Error(failed?.detail || now.attempt.detail || 'Update refused');
      return (
        now.app_sha === target &&
        now.attempt.state === 'done' &&
        now.state === 'up_to_date' &&
        [HOME_MACHINE_ID, machine_id].every((id) =>
          now.machines.some(
            (m) =>
              m.machine_id === id && m.state === 'current' && m.present && m.build_id === build,
          ),
        )
      );
    }, 'for the selected public builds');
    await save('Verify the installed signature and folders');
    await launcher.verify_current();
    const current = mac_installation_paths(original.home);
    const home = join(original.home, INSTALLED_NAMES.mac_home_folder.newest);
    for (const folder of [home, current.state, current.install, current.app])
      assert.equal(await realpath(folder), folder);
    assert.equal(await realpath(root), home);
    assert.equal(await realpath(original.state), current.state);
    assert.equal(await realpath(original.install), current.install);
    assert.equal(
      current.state,
      join(original.home, INSTALLED_NAMES.mac_joined_machine_data_folder.newest),
    );
    assert.equal(
      current.install,
      join(original.home, INSTALLED_NAMES.mac_joined_machine_program_folder.newest),
    );
    assert.equal(
      current.app,
      join(original.home, 'Applications', INSTALLED_NAMES.mac_joined_machine_app.newest),
    );
    assert.equal(current.job, INSTALLED_NAMES.mac_joined_machine_job.newest);
    report.folders = { home, state: current.state, program: current.install, app: current.app };
    await save('Check the restarted services and home response');
    const last = await jobs(INSTALLED_NAMES.home_service.newest, current.job);
    report.after = last.map(summary);
    for (const [index, job] of last.entries()) {
      assert.notEqual(job.pid, first[index]!.pid);
      if (index < 2) assert.ok(job.program?.startsWith(home + '/'), job.label);
      else assert.equal(job.program, current.app_executable);
      if (index > 0) assert.ok(job.command.includes('updates/releases/' + target), job.label);
    }
    const health = await fetch(url + '/api/health?expected_sha=' + target, {
      signal: AbortSignal.timeout(10000),
    });
    assert.ok(health.ok);
    report.health = health.status;
    await save('Complete joined work and read its file');
    report.work = await turn();
    const after = await public_mac_contacts(url, machine_id, current, false);
    report.contacts_after = after;
    report.contacts_result =
      !contacts.allowed || after.allowed === undefined
        ? 'Could not establish whether Contacts access survived'
        : after.allowed
          ? 'The Messages helper kept Contacts access'
          : 'The Messages helper lost Contacts access';
    console.log(report.contacts_result);
    await save('Passed');
  } catch (error) {
    report.error = String(error);
    const now = await status();
    report.home = now?.app_sha;
    report.previous_home_healthy =
      (
        await fetch(url + '/api/health?expected_sha=' + inputs.predecessor.sha, {
          signal: AbortSignal.timeout(10000),
        }).catch(() => null)
      )?.ok ?? false;
    report.attempt = now?.attempt;
    const joined = now?.machines.find((m) => m.machine_id === machine_id);
    report.joined = joined;
    try {
      await launcher.verify_unchanged();
      assert.ok(
        joined?.present && joined.build_id === previous,
        'Previous machine is not connected',
      );
      report.previous_work = await turn(true);
    } catch (probe) {
      report.recovery_error = String(probe);
    }
    await save(String(report.phase));
    await page
      .screenshot({ path: join(evidence, 'update-failure.png'), timeout: 5000 })
      .catch(() => {});
    throw error;
  } finally {
    await browser.close();
  }
}
