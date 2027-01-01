/** Test branch only: the window of the app, from stock Electron and the files of this repository. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron, type Page } from 'playwright';

const source = process.env.GITHUB_WORKSPACE!;
interface Seen {
  readonly at: string;
  readonly address: string;
  readonly cover: string | null;
  readonly card: string | null;
  readonly workspace: boolean;
  readonly words: string;
}
export async function open_app(o: { base: string; evidence: string; url: string; name: string }) {
  const data = join(o.base, 'app-data');
  const pictures = join(o.evidence, 'app-' + o.name);
  const again = existsSync(data);
  await mkdir(data, { recursive: true });
  await mkdir(pictures, { recursive: true });
  const tailscale = join(data, 'tailscale');
  await writeFile(tailscale, `#!/bin/sh\necho '{"BackendState":"Running"}'\n`);
  await chmod(tailscale, 0o755);
  const desktop = join(source, 'desktop');
  const app = await _electron.launch({
    executablePath: createRequire(join(desktop, 'package.json'))('electron') as unknown as string,
    args: [desktop, '--no-sandbox'],
    env: {
      ...(process.env as Record<string, string>),
      REGULAR_STAFF_DESKTOP_USER_DATA: data,
      REGULAR_STAFF_LOCAL_SERVER_ADDRESS: o.url,
      REGULAR_STAFF_TAILSCALE_CLI: tailscale,
    },
    timeout: 90_000,
  });
  const seen: Seen[] = [];
  const shown = (page: Page) => !page.url().includes('/saved-data-move');
  await app.firstWindow();
  const window =
    app.windows().find(shown) ?? (await app.waitForEvent('window', { predicate: shown }));
  const look = async (): Promise<Omit<Seen, 'at'>> => {
    const page = app.windows().findLast(shown) ?? window;
    return page.evaluate(() => {
      const cover = document.querySelector('[data-update-cover][open]');
      const card = document.querySelector('[data-shell-status] .status-card');
      const place = document.querySelector('section[data-screen="workspace"]');
      return {
        address: location.origin + location.pathname,
        cover: cover?.getAttribute('data-update-phase') ?? null,
        card: card?.getAttribute('data-status-state') ?? null,
        workspace: place !== null,
        words:
          (
            (cover ?? card ?? (place ? null : document.body)) as HTMLElement | null
          )?.innerText.slice(0, 300) ?? '',
      };
    });
  };
  const picture = (name: string) =>
    (app.windows().findLast(shown) ?? window)
      .screenshot({ path: join(pictures, name + '.png'), timeout: 10_000 })
      .catch(() => {});
  let watches = true;
  const watched = (async () => {
    let last = '';
    while (watches) {
      const now = await look().catch(() => null);
      // The clock of an update changes each second.
      const what = now && JSON.stringify(now).replace(/\d+:\d\d/g, '');
      if (now && what && what !== last) {
        last = what;
        seen.push({ at: new Date().toISOString(), ...now });
        if (seen.length <= 60) await picture(String(seen.length).padStart(2, '0'));
        await writeFile(join(pictures, 'seen.json'), JSON.stringify(seen, null, 2));
      }
      await delay(200);
    }
  })();
  /** The person sees the work of the home, and no card says that the home is away. */
  const finds_the_home = async (seconds = 120) => {
    const until = performance.now() + seconds * 1000;
    for (;;) {
      const now = await look().catch(() => null);
      // The page asks the home through the app. A notice of an earlier update can still be open.
      const answers = await (app.windows().findLast(shown) ?? window)
        .evaluate(() => fetch('/api/updates').then(({ ok }) => ok))
        .catch(() => false);
      if (now?.workspace && answers && now.cover !== 'updating' && now.card !== 'unreachable') {
        await picture('finds-the-home');
        return;
      }
      if (performance.now() > until) {
        await picture('does-not-find-the-home');
        assert.fail(`The app does not find the home: ${JSON.stringify(now)}`);
      }
      await delay(500);
    }
  };
  if (!again) {
    await window.getByRole('button', { name: 'Set up', exact: true }).click();
    await window.getByRole('button', { name: /^This (computer|Mac)/ }).click();
    await window.getByRole('button', { name: 'Connect to it', exact: true }).click();
  }
  return {
    seen,
    finds_the_home,
    async close() {
      watches = false;
      await watched;
      await app.close();
    },
  };
}
