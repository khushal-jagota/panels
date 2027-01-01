/** Test branch only: an update inside the app to a build of `staging`, before the one that moves. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { HOME_MACHINE_ID } from '../../../execution_identity.ts';
import type { AgentProgramReport, MachineUpdateState } from '../../updates/view_contracts.d.ts';
import { finish_home_setup } from './finish_home_setup.ts';
import { late_installer_start } from './installed_retry.ts';
import { installed_update_labels } from './installed_update_labels.ts';

const run = promisify(execFile);
const RELEASE_FILES = [
  'releases.json',
  'publication.json',
  process.platform === 'darwin' ? 'mac-home.zip' : 'app.zip',
  'machine.zip',
];

export async function update_inside_the_app(o: {
  base: string;
  root: string;
  url: string;
  service: string;
  machine_id: string;
  through: string;
}): Promise<void> {
  const feed = join(o.base, 'feed');
  const publish = async (from: string, keep: string) => {
    for (const name of RELEASE_FILES) {
      await rename(join(feed, name), join(o.base, keep, name));
      await rename(join(o.base, from, name), join(feed, name));
    }
  };
  // `via` holds the build of staging, and then the newest one until this update has ended.
  await rename(join(o.base, 'via'), join(o.base, 'via-now'));
  await run('mkdir', [join(o.base, 'newest')]);
  await publish('via-now', 'newest');
  const status = async () => {
    const response = await fetch(o.url + '/api/updates', {
      signal: AbortSignal.timeout(5_000),
    }).catch(() => null);
    return response?.ok ? await response.json() : null;
  };
  const wait = async (what: string, ready: (seen: any) => boolean | Promise<boolean>) => {
    const until = performance.now() + 10 * 60_000;
    for (;;) {
      const seen = await status();
      if (seen && (await ready(seen))) return seen;
      assert.ok(performance.now() < until, `${what}: ${JSON.stringify(seen)?.slice(0, 3000)}`);
      await delay(1_000);
    }
  };
  const labels = installed_update_labels((await status()).card.experience.copy);
  await run('python3', [
    'server/environments/release/testing/configure_feed.py',
    o.base,
    (await readFile(join(feed, 'port'), 'utf8')).trim(),
    o.service,
    o.root,
  ]);
  await wait('The home does not find the build', (seen) => seen.available?.app_sha === o.through);
  await finish_home_setup(o.url);
  const build_id = JSON.parse(await readFile(join(feed, 'publication.json'), 'utf8')).parts
    .machines[process.platform === 'darwin' ? 'darwin-arm64' : 'linux-x86_64'].build_id;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(o.url);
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
    const first = await Promise.race([
      confirm.waitFor().then(() => 'dialog'),
      started.then(() => 'started'),
    ]);
    if (first === 'dialog') await confirm.click();
    assert.ok((await started).ok());
    let presses = 1;
    const ended = await wait('The first update did not end', async (seen) => {
      const { attempt } = seen;
      if (attempt?.state === 'failed') {
        assert.ok(
          presses < 3 && late_installer_start(process.platform, attempt.detail),
          attempt.detail,
        );
        if (!seen.allowed_actions.includes('retry')) return false;
        presses++;
        const again = `${o.url}/api/updates/attempts/${encodeURIComponent(attempt.attempt_id)}/retry`;
        assert.ok((await fetch(again, { method: 'POST' })).ok);
        return false;
      }
      return (
        seen.app_sha === o.through &&
        attempt?.state === 'done' &&
        [HOME_MACHINE_ID, o.machine_id].every((id) =>
          seen.machines.some(
            (m: MachineUpdateState) =>
              m.machine_id === id && m.present && m.state === 'current' && m.build_id === build_id,
          ),
        ) &&
        !seen.agent_programs?.some((m: AgentProgramReport) => m.state !== 'done')
      );
    });
    // As a person who read what is new. The card of the next update stands behind that page.
    if (ended.release_page?.waits) {
      const seen = `${o.url}/api/updates/attempts/${ended.attempt.attempt_id}/release-page-seen`;
      assert.ok((await fetch(seen, { method: 'POST' })).ok);
    }
    await page.reload();
    await page.waitForTimeout(3_000);
    await page.screenshot({ path: join(o.base, 'evidence/after-first-update.png') });
  } finally {
    await browser.close();
  }
  await run('mkdir', [join(o.base, 'done')]);
  await publish('newest', 'done');
  if (process.platform === 'linux') {
    // The next step sets the feed again, and expects the service as it was installed.
    await rm(join(homedir(), `.config/systemd/user/${o.service}.service.d/qualification.conf`));
    await run('systemctl', ['--user', 'daemon-reload']);
  }
}
