/**
 * The place for the first try of the calendar: a Regular Staff of its own with invented data, which runs this
 * checkout with the sample calendar in it. `docs/calendar.md` says how to use it.
 *
 *   node scripts/calendar-try.ts           prints an address for a browser
 *   node scripts/calendar-try.ts --app     also opens a copy of the Mac app, beside the real one
 *   node scripts/calendar-try.ts --behind  the same, behind all windows and without a Dock icon, for an agent
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { REPO_ROOT, startServer, stopServer } from '../tests/e2e/support/server.ts';

const appRoot = mkdtempSync(join(tmpdir(), 'calendar-try-'));
for (const folder of ['assets', 'static']) cpSync(join(REPO_ROOT, folder), join(appRoot, folder), { recursive: true });
const built = process.env.CALENDAR_TRY_SCREENS;
if (built) cpSync(built, join(appRoot, 'web/dist'), { recursive: true });
else {
  const build = spawnSync(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'build', '--mode', 'calendar-try', '--outDir', join(appRoot, 'web/dist'), '--emptyOutDir'],
    { cwd: join(REPO_ROOT, 'web'), stdio: ['ignore', 'ignore', 'inherit'] },
  );
  if (build.status !== 0) process.exit(1);
}

// The screens start at the same time, and there the clock runs on.
const server = await startServer({
  appRoot,
  host: 'test_host',
  fakeNow: '2027-01-12T10:42:00',
});
const post = async (path: string, body: object): Promise<{ id: string }> => {
  const answer = await fetch(server.base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!answer.ok) throw new Error(`${path} -> ${answer.status}: ${await answer.text()}`);
  return answer.json() as Promise<{ id: string }>;
};
const project = await post('/api/projects', { name: 'Northlight Studio' });
for (const [title, tickets] of [
  ['Weddings', ['Gallery for Ines and Paul', 'Price list for 2028']],
  ['Studio site', ['Move the blog']],
  ['Books', ['Close the year']],
] as const) {
  const { id } = await post('/api/managers', {
    title,
    project_id: String(project.id),
  });
  for (const ticket of tickets)
    await post('/api/tickets', {
      worker_type: 'coding',
      title: ticket,
      brief: 'Invented.',
      manager: { kind: 'manager', id },
    });
}
console.log(`\nThe calendar: ${server.base}/#/calendar\nThe key \` opens the switches of the sample. Control-C ends the try.`);

let app: ChildProcess | null = null;
const behind = process.argv.includes('--behind');
if (behind || process.argv.includes('--app')) {
  const desktop = join(REPO_ROOT, 'desktop'),
    folder = join(appRoot, 'desktop'),
    userData = join(appRoot, 'app-data');
  const compiled = spawnSync(process.execPath, [join(desktop, 'node_modules/typescript/bin/tsc'), '-p', desktop, '--outDir', join(folder, 'build')], {
    stdio: 'inherit',
  });
  if (compiled.status !== 0) process.exit(1);
  cpSync(join(desktop, 'package.json'), join(folder, 'package.json'));
  cpSync(join(desktop, 'resources'), join(folder, 'resources'), {
    recursive: true,
  });
  // A package inside another one comes with it.
  const needed = spawnSync('npm', ['ls', '--omit=dev', '--all', '--parseable'], { cwd: desktop, encoding: 'utf8' })
    .stdout.trim()
    .split('\n')
    .slice(1)
    .map((packed) => relative(desktop, packed))
    .filter((packed) => packed.lastIndexOf('node_modules') === 0);
  for (const packed of needed) cpSync(join(desktop, packed), join(folder, packed), { recursive: true, dereference: true });
  for (const packed of ['web/dist', 'assets', 'static'])
    cpSync(join(appRoot, packed), join(folder, 'build/packed', packed), {
      recursive: true,
    });
  for (const page of ['server_update_page', 'screen_recovery_page'])
    cpSync(join(desktop, page), join(folder, 'build/packed', page), {
      recursive: true,
    });
  // The app knows its home already, so it asks for no setup.
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(userData, 'server.json'), JSON.stringify({ address: server.base }));
  // The keys that show a window to the staff stay with the real app.
  writeFileSync(join(userData, 'capture-shortcut.json'), 'false');
  // Electron reads this file before the app. The app itself stays as it is.
  const stays = join(appRoot, 'behind.cjs');
  writeFileSync(
    stays,
    `const { app, BrowserWindow } = require('electron');
if (process.platform === 'darwin') app.setActivationPolicy('accessory');
app.focus = () => {};
const { showInactive, blur } = BrowserWindow.prototype;
BrowserWindow.prototype.focus = () => {};
BrowserWindow.prototype.show = BrowserWindow.prototype.showInactive = function () {
  this.setOpacity(0);
  showInactive.call(this);
  blur.call(this);
  this.setOpacity(1);
};
`,
  );
  app = spawn(
    createRequire(join(desktop, 'package.json'))('electron') as string,
    [
      // A page that no person sees draws at its full pace too.
      ...(behind ? ['-r', stays, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'] : []),
      folder,
      ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
      ...process.argv.slice(2).filter((word) => word !== '--app' && word !== '--behind'),
    ],
    { env: { ...process.env, REGULAR_STAFF_DESKTOP_USER_DATA: userData, REGULAR_STAFF_LOCAL_SERVER_ADDRESS: server.base }, stdio: 'inherit' },
  );
}
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    app?.kill();
    void stopServer(server).then(() => {
      rmSync(appRoot, { recursive: true, force: true });
      rmSync(server.root, { recursive: true, force: true });
      process.exit(0);
    });
  });
