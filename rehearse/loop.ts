// Throwaway. Opens the app again and again at a home that needs a newer app.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Page } from '@playwright/test';
import { startServer, stopServer, restartServer } from './support/server.ts';
import { forward, forwardLiveConnection, waitForHomeScreens, startChatWithPage, leaveUnsentWork } from './desktop/unsent_work.ts';
const [out, count, late] = process.argv.slice(2) as [string, string, string]; mkdirSync(out, { recursive: true });
const data = join(homedir(), 'Library/Application Support/Regular Staff'); mkdirSync(data, { recursive: true });
const exe = '/Applications/Regular Staff.app/Contents/MacOS/Regular Staff';
const home = await startServer({ host: 'test_host' });
let from = 0, asked: string[] = []; const note = (t: string) => asked.push(`${Date.now() - from} ${t}`);
const peer = createServer((q, r) => { const path = q.url!.split('?')[0]!; const at = Date.now();
  if (path === '/latest-mac.yml') { r.end(`version: 0.0.101\nfiles:\n  - url: Regular-Staff-arm64.zip\n    sha512: x\n    size: 1\npath: Regular-Staff-arm64.zip\nsha512: x\nreleaseDate: "2026-12-31T00:00:00.000Z"\nbridgeVersion: 11\n`); return; }
  r.on('close', () => note(`${q.method} ${path} ${r.statusCode} ${r.writableFinished ? '' : 'cut '}${Date.now() - at}ms`)); forward(home, q, r); });
peer.on('upgrade', (_q, s) => { note('ws open'); let last = Buffer.alloc(0); const write = s.write.bind(s); (s as any).write = (c: any, ...a: any[]) => { last = Buffer.from(c); return write(c, ...a); };
  s.on('data', d => note('ws in ' + d.length)); s.on('close', () => note('ws closed, last out ' + last.subarray(0, 24).toString('hex'))); });
forwardLiveConnection(home, peer);
await new Promise<void>(r => peer.listen(18769, '127.0.0.1', r));
writeFileSync(join(data, 'server.json'), JSON.stringify({ address: 'http://127.0.0.1:18769' }));
let armed = false; let last: ReturnType<typeof spawn> | undefined; let closedAt = 0, before = '';
const programs = () => execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,stat=,command='], { encoding: 'utf8' }).split('\n').filter(l => l.includes('/Regular Staff.app/')).map(l => l.trim().replace(/\/Applications.*\/MacOS\//, '').slice(0, 90)).join(' / ') || 'none';
async function open() {
  const left = programs(); from = Date.now(); asked = []; before = `${closedAt ? from - closedAt : '-'} ms after the last close, left over: ${left}`;
  const child = spawn(exe, ['--remote-debugging-port=18770', '--mute-audio', '-ApplePersistenceIgnoreState', 'YES'], { env: { ...process.env, PROOF_LATE: armed ? late : '0' } });
  let said = ''; for (const s of [child.stdout, child.stderr]) s.on('data', d => { said += `${Date.now() - from} ${d}`; });
  last = child; let ended = ''; const gone = new Promise<void>(r => child.on('exit', (code, signal) => { ended = `${Date.now() - from} ${code ?? signal}`; closedAt = Date.now(); r(); }));
  for (let i = 0; i < 150 && !ended && !await fetch('http://127.0.0.1:18770/json/version').then(r => r.ok, () => false); i++) await delay(200);
  // The same way as in the signed proof.
  const browser = await chromium.connectOverCDP('http://127.0.0.1:18770'); const context = browser.contexts()[0]!;
  const first = context.pages().map(p => p.url());
  const page = context.pages()[0] ?? await context.waitForEvent('page');
  const attached = Date.now() - from; const urls: string[] = [page.url()]; page.on('framenavigated', f => { if (f === page.mainFrame()) urls.push(`${Date.now() - from} ${f.url()}`); });
  return { child, gone, page, context, browser, first, attached, urls, said: () => said, ended: () => ended };
}
const crashes = join(homedir(), 'Library/Logs/DiagnosticReports'); const kept = new Set<string>();
const keepCrashes = (n: number) => { for (const name of existsSync(crashes) ? readdirSync(crashes) : []) if (/\.(ips|crash)$/.test(name) && !kept.has(name)) { kept.add(name); copyFileSync(join(crashes, name), join(out, `crash-${n}-${name.replace(/ /g, '-')}`)); console.log(` start ${n}: crash report ${name}`); } };
const press = (pid: number) => { try { execFileSync('/usr/bin/osascript', ['-e', `tell application "System Events" to click button "Continue" of sheet 1 of window 1 of (first process whose unix id is ${pid})`], { timeout: 15_000, stdio: 'pipe' }); return 'pressed'; } catch (error) { return 'no question'; } };
const limited = <T,>(p: Promise<T>, name: string) => Promise.race([p.catch(e => `${name}: ${String(e).slice(0, 200)}`), delay(5000, `${name}: no answer in 5 s`)]);
const look = (p: Page) => limited(p.evaluate(() => ({ url: location.href, visible: document.visibilityState, focus: document.hasFocus(), html: { ...document.documentElement.dataset }, inApp: document.getElementById('app')?.childElementCount,
  open: [...document.querySelectorAll('dialog[open]')].map(d => d.className), page: !!document.querySelector('[data-newer-app]'), text: document.body.innerText.replace(/\s+/g, ' ').slice(0, 300), session: Object.entries(sessionStorage).map(([k, v]) => k + '=' + v.slice(0, 160)) })), 'look');
const frame = (p: Page) => limited(p.evaluate(() => new Promise<string>(r => { requestAnimationFrame(() => r('frame')); setTimeout(() => r('no frame in 2 s'), 2000); })), 'frame');
let bad = 0; const times: number[] = [];
let app = await open(); await app.page.waitForURL('regularstaff://app/**'); await waitForHomeScreens(app.page, home);
await leaveUnsentWork(app.page, await startChatWithPage(home));
await app.page.evaluate(() => (window as any).__regularStaffPrepareScreenReplacement({ restart: true }));
app.child.kill('SIGTERM'); await app.gone;
home.environment.REGULAR_STAFF_TEST_DESKTOP_BRIDGE = '12'; await restartServer(home);
armed = true; const burn: ReturnType<typeof spawn>[] = [];
for (let n = 1; n <= Number(count); n++) {
  if (n === Math.floor(Number(count) / 2)) { console.log('now with a busy computer'); for (let i = 0; i < 6; i++) burn.push(spawn('/usr/bin/yes', { stdio: 'ignore' })); }
  if (n % 2) execFileSync('/usr/bin/defaults', ['write', 'com.regularstaff.desktop', 'PermissionsBeforeMove', '-dict', 'notifications', 'changed']);
  try { app = await open(); } catch (error) { bad++; console.log(`START ${n} FAILED before a page, ${before}, end ${last?.exitCode ?? last?.signalCode} ${String(error).slice(0, 300)}`); await delay(5000); keepCrashes(n); execFileSync('/usr/sbin/screencapture', ['-x', join(out, `bad-${n}.png`)]); last?.kill('SIGKILL'); await delay(5000); continue; }
  try { await app.page.waitForURL('regularstaff://app/**'); await app.page.locator('[data-newer-app]').getByRole('heading', { name: 'One more update' }).waitFor({ timeout: 12_000 }); times.push(Date.now() - from); }
  catch (error) {
    bad++; execFileSync('/usr/sbin/screencapture', ['-x', join(out, `bad-${n}.png`)]);
    console.log(`START ${n} FAILED question=${n % 2} attached=${app.attached} ${String(error).slice(0, 300).replace(/\s+/g, ' ')}`);
    console.log(' before:', before);
    console.log(' ended:', app.ended() || 'still runs', '| programs:', execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,stat=,command='], { encoding: 'utf8' }).split('\n').filter(l => l.includes('/Regular Staff')).map(l => l.slice(0, 130)).join(' / '));
    console.log(' pages at first:', app.first.join(' '), '| now:', app.context.pages().map(p => p.url()).join(' '), '| moves:', app.urls.join(' > '));
    console.log(' page:', JSON.stringify(await look(app.page)), await frame(app.page));
    // A second connection sees the app without the past of the first one.
    try { const again = await chromium.connectOverCDP('http://127.0.0.1:18770'); for (const p of again.contexts()[0]!.pages()) console.log(' second look:', p.url(), JSON.stringify(await look(p)), await frame(p)); await again.close().catch(() => {}); } catch (error) { console.log(' second look:', String(error).slice(0, 200)); }
    console.log(' home:', asked.slice(0, 60).join(' | ')); console.log(' app says:', app.said().slice(-1500).replace(/\n/g, ' / '));
    const later = (() => { try { return execFileSync('/usr/bin/osascript', ['-e', `tell application "System Events" to tell (first process whose unix id is ${app.child.pid})
      repeat with shown in (get windows)
        if exists button "Later" of shown then
          click button "Later" of shown
          return "pressed"
        end if
      end repeat
      return "no such question"
    end tell`], { encoding: 'utf8', timeout: 15_000 }).trim(); } catch (error) { return String(error).slice(0, 150); } })();
    await delay(6_000); execFileSync('/usr/sbin/screencapture', ['-x', join(out, `bad-${n}-later.png`)]); console.log(' Later:', later); console.log(' after Later:', JSON.stringify(await look(app.page)), '| home:', asked.slice(60).join(' | ').slice(0, 1500));
  }
  if (n < 3) console.log(` good example ${n}:`, app.first.join(' '), app.urls.join(' > '), asked.join(' | ').slice(0, 2500));
  appendFileSync(join(out, 'all.txt'), `== ${n}\n${asked.join('\n')}\n`);
  await delay(n % 3 === 0 ? 5000 : 1000); const question = n % 2 ? press(app.child.pid!) : 'not asked'; await delay(500); const quitAt = Date.now(); app.child.kill('SIGTERM');
  const closing = app; const limit = setTimeout(() => { console.log(`start ${n} did not quit`); closing.child.kill('SIGKILL'); }, 20_000); await app.gone; clearTimeout(limit); await app.browser.close().catch(() => {}); keepCrashes(n); console.log(`start ${n}: ${before}; ${question}, quit after ${Date.now() - quitAt} ms, end ${app.ended()}`);
}
for (const b of burn) b.kill();
console.log(`starts ${count}, bad ${bad}, ms ${times.join(' ')}`); await stopServer(home); process.exit(0);
