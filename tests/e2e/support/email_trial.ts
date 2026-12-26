/**
 * A test copy of Regular Staff with invented emails, to look at and to press:
 *   scripts/dev npm --prefix tests/e2e run email-trial [-- PORT [HOST NAME[:PORT OF THE PROXY]]]
 * With a host name, a proxy can stand in front of it. The proxy keeps the Host header.
 * Its database is new each time. A stand-in takes the place of Gmail, so nothing can go out.
 */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, startServer, stopServer } from './server.ts';

if (!existsSync(join(REPO_ROOT, 'web/dist/index.html')))
  throw new Error('Build the web app first: scripts/dev npm --prefix web ci && scripts/dev npm --prefix web run build');
const [port, proxy] = process.argv.slice(2);
const [host_name, proxy_port] = proxy?.split(':') ?? [];
const home = await startServer({
  host: 'test_host',
  port: Number(port ?? 0),
  fakeNow: '',
  environment: { PANELS_TEST_EMAILS: '1', ...(host_name ? { PLAN_HOME_NAME: host_name } : {}) },
});
async function stop(code: number): Promise<never> {
  await stopServer(home);
  rmSync(home.root, { recursive: true, force: true });
  process.exit(code);
}
const seeded = await fetch(`${home.base}/api/test/emails/seed`, { method: 'POST' });
if (!seeded.ok) {
  console.error(await seeded.text());
  await stop(1);
}
const address = proxy ? `https://${proxy}` : home.base;
console.log(`
Emails to review:  ${address}/#/review
Test controls:     ${address}/api/test/emails/   (let the days pass, and what went out)
${host_name && !proxy_port ? 'If the proxy has a port of its own, add it after the host name.\n' : ''}Stop with Ctrl+C. Everything is then removed.
`);
let count = 0;
const watch = setInterval(async () => {
  const answer = await fetch(`${home.base}/api/test/emails/count`).catch(() => null);
  const { emails = [] } = answer?.ok ? await answer.json() : {};
  for (; count < emails.length; count += 1)
    console.log(`${count + 1} sent by the stand-in: ${emails[count].input.subject}`);
}, 1000);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    clearInterval(watch);
    void stop(0);
  });
