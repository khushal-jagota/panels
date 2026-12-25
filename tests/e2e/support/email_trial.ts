/**
 * A test copy of Regular Staff with invented emails, to look at and to press:
 *   scripts/dev npm --prefix tests/e2e run email-trial [-- PORT]
 * Its database is new each time. A stand-in takes the place of Gmail, so nothing can go out.
 */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT, startServer, stopServer } from './server.ts';

if (!existsSync(join(REPO_ROOT, 'web/dist/index.html')))
  throw new Error('Build the web app first: scripts/dev npm --prefix web ci && scripts/dev npm --prefix web run build');
const home = await startServer({
  host: 'test_host',
  port: Number(process.argv[2] ?? 0),
  fakeNow: '',
  environment: { PANELS_TEST_EMAILS: '1' },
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
console.log(`
Emails to review:  ${home.base}/#/review
What went out:     ${home.base}/api/test/emails/
Stop with Ctrl+C. Everything is then removed.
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
