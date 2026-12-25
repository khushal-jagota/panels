// The whole first way of one person on Ubuntu 24.04, with the released version.
import { writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { INSTALL, OUT, Terminal, host_rx, record, redact, sh, sleep } from './lib.mjs';
const HOME = 'http://127.0.0.1:8767';
const ROOT = '/home/sam/.local/share/panels-home';
const browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--no-sandbox', '--window-size=1440,1000'], env: { ...process.env, DISPLAY: ':98' } });
const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
let page = await context.newPage();
page.setDefaultTimeout(20000);
const MASK = ['[data-backend-sign-in-code]', 'input[data-backend-sign-in-return-url]'];
const see = async (name, title, extra = {}, p = page) => {
  // A dialog lies above the picture mask, so the page itself loses each code before the picture.
  await p.evaluate(() => document.querySelectorAll('[data-backend-sign-in-code]').forEach((e) => { e.textContent = 'XXXX-XXXXX'; }));
  await p.screenshot({ path: `${OUT}/${name}.png`, mask: MASK.map((s) => p.locator(s)), maskColor: '#999999' }).catch((e) => console.log('no shot', name, e.message));
  const text = await p.evaluate(() => document.body.innerText).catch(() => '');
  record({ name, title, kind: 'browser', address: redact(p.url().split('?')[0]), text: text.slice(0, 6000), ...extra });
};
const step = async (name, run) => {
  try { await run(); } catch (e) {
    await see(`${name}-fault`, 'The walk script met a fault here', { error: String(e).slice(0, 700) });
  }
};
const timed = async (run) => { const rx = host_rx(), t = Date.now(); await run(); return { seconds: +((Date.now() - t) / 1000).toFixed(1), mb: +((host_rx() - rx) / 1e6).toFixed(1) }; };
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
const read = async (path) => sh(`wget -qO- ${HOME}${path}`);

// 1. The website and the guide
await step('01-website', async () => {
  const t = await timed(() => page.goto('https://regularstaff.com/', { waitUntil: 'load' }));
  await sleep(4000); await see('01-website', 'The website', t);
});
await step('02-guide', async () => {
  await page.getByRole('link', { name: 'Get Regular Staff' }).first().click({ timeout: 8000 }).catch((e) => console.log('link', String(e).slice(0, 600)));
  await page.waitForLoadState('load'); await sleep(3000);
  if (!page.url().includes('installation.md')) await page.goto('https://github.com/khushal-jagota/panels/blob/main/ops/mac-home/installation.md');
  await sleep(2000);
  const facts = await page.evaluate(() => {
    const article = document.querySelector('article'), blocks = [...document.querySelectorAll('article pre')];
    const code = blocks.find((b) => b.innerText.includes('panels_install.py'));
    const top = (e) => Math.round(e.getBoundingClientRect().top + scrollY);
    const until = document.createRange(); until.setStart(article, 0); until.setEndBefore(code);
    return { title: document.title, page_height: document.documentElement.scrollHeight, command_at: top(code), window: innerHeight,
      words_before_the_command: until.toString().split(/\s+/).length, words: article.innerText.split(/\s+/).length,
      command_width_shown: code.clientWidth, command_width: code.scrollWidth, headings: [...article.querySelectorAll('h1,h2,h3')].map((h) => h.innerText) };
  });
  await see('02-guide', 'The guide on GitHub', { facts });
  await page.evaluate(() => [...document.querySelectorAll('article pre')].find((b) => b.innerText.includes('panels_install.py')).scrollIntoView({ block: 'center' }));
  await sleep(700); await see('03-guide-command', 'The command in the guide');
});

// 2. The terminal
const pw = process.env.SAM_PASSWORD;
let term = new Terminal('sam', { password: pw });
await term.open('sudo login -f sam');
await term.run('04-no-curl', INSTALL, { title: 'The command, first try' });
await term.run('05-install-curl', 'sudo apt install -y curl', { title: 'Install curl' });
if (sh('command -v curl').includes('exit')) { term.close(); process.exit(1); }
await term.run('06-lingering', INSTALL, { title: 'The command, second try' });
await term.run('07-enable-linger', 'loginctl enable-linger "$USER"', { title: 'Turn on lingering', timeout: 60 });
if (!sh('loginctl show-user sam --property=Linger --value').includes('yes')) {
  record({ name: '07-linger-by-sudo', kind: 'note', title: 'The advised command did not turn on lingering' });
  await term.run('07b-sudo-linger', 'sudo loginctl enable-linger "$USER"', { title: 'Turn on lingering with sudo' });
}
await term.run('08-install', INSTALL, { title: 'The command, third try', timeout: 900, during: [{ at: 1.5, do: (t) => t.shot('08-install-silent') }, { at: 8, do: (t) => t.shot('08-install-middle') }] });
if (!sh('wget -qO- http://127.0.0.1:8767/api/home-setup').includes('agents')) { term.close(); process.exit(1); }
await term.run('09-what-it-made', `systemctl --user list-units --all 'com.panels*' --no-pager --no-legend; ls ~ ~/.local/bin; ls ~/.local/share/applications; du -sh ~/.local/share/panels-home`, { title: 'What the install made' });
await term.run('10-panels-command', 'panels project list', { title: 'The panels command in the same terminal' });
writeFileSync(`${OUT}/installed.txt`, redact(sh(`sudo du -xk --max-depth=3 ${ROOT} | sort -rn | head -60; sudo ls -la ${ROOT} /home/sam/.config/systemd/user /home/sam/.local/bin; sudo cat /home/sam/.config/systemd/user/com.panels.home.service; ps -u sam -o pid,rss,args | cut -c1-160; sudo sysctl kernel.apparmor_restrict_unprivileged_userns; grep -A12 'set-self-linger' /usr/share/polkit-1/actions/org.freedesktop.login1.policy | grep -E 'action|allow_'`)));

// 3. The setup in the browser
await step('11-hello', async () => {
  const t = await timed(async () => { await page.goto(HOME); await button('Set up').waitFor(); });
  await sleep(1500); await see('11-hello', 'The app opens', t);
});
await step('12-agents', async () => {
  await button('Set up').click();
  const t = await timed(() => page.locator('[data-agent-state]').first().waitFor());
  await sleep(4000); await see('12-agents', 'Choose your agents', { ...t, agents: await page.locator('[data-agent]').evaluateAll((l) => l.map((e) => [e.dataset.agent, e.dataset.agentState, e.innerText.replace(/\n/g, ' | ')])) });
});
for (const [n, key] of [['13', 'codex'], ['14', 'claude']])
  await step(`${n}-${key}`, async () => {
    const row = page.locator(`[data-agent="${key}"]`);
    const sheet = page.locator('[data-backend-sign-in-sheet]');
    const t = await timed(async () => {
      await row.getByRole('button').first().click();
      await sleep(1200); await see(`${n}-${key}-installing`, 'The agent installs');
      await sheet.locator('[data-backend-sign-in-url], [role=alert]').first().waitFor({ timeout: 420000 });
    });
    await sleep(600); await see(`${n}-${key}-sign-in`, 'The sign-in', t);
    const [opened] = await Promise.all([context.waitForEvent('page', { timeout: 15000 }), sheet.locator('[data-backend-sign-in-url]').click()]);
    await opened.waitForLoadState('load').catch(() => {}); await sleep(6000);
    await see(`${n}-${key}-provider-page`, 'The page of the provider', {}, opened);
    await opened.close();
    await sheet.locator('[data-backend-sign-in-cancel]').click().catch(() => {});
    await sleep(1500); await see(`${n}-${key}-canceled`, 'After Cancel');
    await sheet.getByRole('button', { name: /^(Close|Done|Cancel)$/ }).last().click({ timeout: 4000 }).catch(() => page.keyboard.press('Escape'));
    await sleep(800);
  });
writeFileSync(`${OUT}/backends.json`, redact(await read('/api/conversation/backends')));
await step('15-model', async () => {
  await button('Continue').click(); await page.getByText('Choose a model for The Boss.').waitFor(); await sleep(1200);
  await see('15-model', 'Choose a model, with no agent signed in');
});
await step('16-look', async () => {
  await button('Continue').click(); await page.getByText('Choose a look for The Boss.').waitFor(); await sleep(2500);
  await see('16-look', 'Choose a look');
});
await step('17-packages', async () => {
  await button('Continue').click(); await page.getByText('Add packages.').waitFor(); await sleep(1500);
  await see('17-packages', 'Add packages');
  await page.getByRole('button', { name: 'Add Coding' }).click();
  await button('Continue').click();
});
await step('18-github', async () => {
  await page.getByText('Connect GitHub.').waitFor(); await sleep(5000);
  await see('18-github-no-git', 'Connect GitHub on a computer with no Git', { connect_disabled: await button('Connect GitHub').isDisabled() });
  await button('Skip').click();
});
await step('19-task', async () => {
  await page.getByText('Give The Boss a first task.').waitFor(); await sleep(1000);
  await page.locator('textarea[aria-label="First task"]').fill('Change the greeting in my project to "Hello, world".');
  await see('19-first-task', 'Give a first task');
  await button('Continue').click(); await sleep(5000);
  await see('20-after-setup', 'The app after the setup, with no agent signed in');
});
writeFileSync(`${OUT}/first-task-1.json`, redact(await read('/api/home-setup/first-task')));

// 4. From here a scripted test agent stands in for a signed-in Codex.
sh(`sudo install -o sam -g sam -m 700 ${process.env.GITHUB_WORKSPACE}/walk/stand_in.mjs /home/sam/.local/bin/codex; sudo -u sam sh -c 'umask 077; mkdir -p ~/.codex; echo "{\\"tokens\\":{\\"account_id\\":\\"test-agent\\"},\\"last_refresh\\":\\"test\\"}" > ~/.codex/auth.json'`);
await step('21-stand-in', async () => {
  await page.goto(HOME + '/#/settings/backends'); await page.reload(); await sleep(6000);
  await see('21-settings-agents', 'Settings, with the test agent in place');
  await button('Refresh').first().click({ timeout: 5000 }).catch(() => {});
  await sleep(6000);
  await page.goto(HOME + '/#/workspace/chief-of-staff'); await sleep(4000);
  await see('22-boss-waits-for-code', 'The Boss waits for code', { first_task: redact(await read('/api/home-setup/first-task')) });
});
await step('23-connect-github', async () => {
  await button('Connect GitHub').first().click(); await sleep(5000);
  await see('23-github-again', 'Connect GitHub from the app');
});
await term.run('24-install-git', 'sudo apt install -y git', { title: 'Install Git' });
await step('25-github', async () => {
  await page.reload(); await sleep(4000);
  if (await button('Connect GitHub').first().isVisible().catch(() => false)) await button('Connect GitHub').first().click();
  await sleep(5000);
  const inside = button('Connect GitHub').last();
  if (await inside.isVisible().catch(() => false) && !(await inside.isDisabled())) await inside.click();
  const t = await timed(async () => { await page.locator('[data-backend-sign-in-url], [role=alert]').first().waitFor({ timeout: 180000 }); });
  await see('25-github-sign-in', 'Sign in to GitHub', t);
  await page.locator('[data-backend-sign-in-cancel]').click().catch(() => {}); await sleep(1000);
  await page.keyboard.press('Escape'); await sleep(800);
  await see('25-github-canceled', 'After Cancel');
});
await term.run('26-project-guide', 'panels project create --name "My project" --repository-url https://github.com/octocat/Hello-World.git', { title: 'Make the first project, as the guide says' });
await term.run('27-project-path', 'export PATH="$HOME/.local/bin:$PATH"; panels project create --name "My project" --repository-url https://github.com/octocat/Hello-World.git; panels project list', { title: 'The same, after the change of PATH' });
await step('28-boss', async () => {
  await page.goto(HOME + '/#/workspace/chief-of-staff'); await page.reload();
  await sleep(6000); await see('28-boss-closed', 'The page of The Boss after the project');
  await button('Open').last().click({ timeout: 8000 }).catch((e) => console.log('open', String(e).slice(0, 400)));
  const t = await timed(() => page.getByText('This is the test agent.').first().waitFor({ timeout: 45000 }));
  await sleep(1500); await see('28-boss-answers', 'The Boss answers (test agent)', { ...t, first_task: redact(await read('/api/home-setup/first-task')) });
});
// The Boss makes Tickets for a person. The test agent cannot, so the terminal makes it.
writeFileSync('/tmp/ticket.json', JSON.stringify({
  title: 'Change the greeting', project: 'My project', employee_backend: 'codex', employee_launch_model: 'Test model',
  brief: 'Change the greeting in README to "Hello, world".', manager: { kind: 'chief', id: 'chief' },
  stage_reviewers: { needs_brief: null, needs_work: { kind: 'owner', id: 'owner' } },
  workflow: { label: 'Small change', guidance: 'Keep it small.', stages: [
    { id: 'needs_brief', label: 'Brief', gating_field: 'brief', is_terminal: false, ownership_mode: 'worker', instructions: 'Describe the job.' },
    { id: 'needs_work', label: 'Work', gating_field: 'work', is_terminal: false, ownership_mode: 'worker', instructions: 'Do the work.' },
    { id: 'done', label: 'Done', gating_field: null, is_terminal: true, ownership_mode: null, instructions: '' }],
    fields: [{ id: 'brief', label: 'Brief' }, { id: 'work', label: 'Work' }] },
}));
sh('sudo install -o sam -m 644 /tmp/ticket.json /home/sam/ticket.json');
await term.run('29-ticket', 'panels ticket create < ticket.json; panels ticket list', { title: 'Make a Ticket (a person asks The Boss for it)' });
const ticket = () => JSON.parse(sh(`sudo -u sam env HOME=/home/sam ${ROOT}/app/bin/panels ticket list --json`));
await step('30-review', async () => {
  const id = JSON.stringify(ticket()).match(/t_\w{6,}/)[0];
  const t = await timed(async () => { for (let i = 0; i < 90; i++) { if (sh(`sudo -u sam env HOME=/home/sam ${ROOT}/app/bin/panels ticket show ${id} --json`).includes('awaiting_approval')) return; await sleep(1000); } });
  await page.goto(HOME + '/#/review'); await page.reload(); await sleep(5000);
  await see('30-review', 'The finished work waits for review', { ...t, id });
  await button('Review new').click({ timeout: 6000 }).catch(() => {}); await sleep(4000);
  await see('30-review-open', 'The proposal of the Worker');
  const approve = page.getByRole('button', { name: /^Approve/ }).first();
  if (!(await approve.isVisible().catch(() => false))) await term.run('31-approve', `panels ticket approve ${id}`, { title: 'Approve' });
  else await approve.click();
  await sleep(5000); await see('32-done', 'The work is approved', { ticket: redact(sh(`sudo -u sam env HOME=/home/sam ${ROOT}/app/bin/panels ticket show ${id}`)).slice(0, 1500) });
});

// A person who trusts "Ready" gives work to Claude, which nobody signed in.
await step('32-claude', async () => {
  const cards = JSON.parse(await read('/api/conversation/backends')).backends, claude = cards.find((c) => c.backend_key === 'claude');
  const m = claude.available_models[0];
  sh(`sed -e 's/"codex"/"claude"/' -e 's/"Test model"/${JSON.stringify(m.display_name ?? m.label ?? m.model_id)}/' -e 's/Change the greeting"/Work for Claude"/' /tmp/ticket.json > /tmp/ticket2.json; sudo install -o sam -m 644 /tmp/ticket2.json /home/sam/ticket2.json`);
  await term.run('32-claude-ticket', 'panels ticket create < ticket2.json', { title: 'Work for Claude, which shows as Ready', note: JSON.stringify(m).slice(0, 400) });
  await sleep(35000);
  const id = (term.text().match(/t_\w{6,}/) ?? [])[0];
  await page.goto(HOME + '/#/workspace/chief-of-staff'); await page.reload(); await sleep(4000);
  await see('32-claude-boss', 'The Boss shows the Ticket of Claude');
  await page.getByText('Work for Claude').first().click({ timeout: 8000 }); await sleep(5000);
  await see('32-claude-result', 'What the person gets', { ticket: redact(sh(`sudo -u sam env HOME=/home/sam ${ROOT}/app/bin/panels ticket show ${id}`)).slice(0, 2500) });
});

// 5. Log out, log in, restart
const alive = () => sh(`wget -qO- --timeout=3 --tries=1 ${HOME}/api/home-setup`).slice(0, 80);
await step('33-logout', async () => {
  term.tmux('send-keys', '-t', 'p', '-l', 'exit'); term.tmux('send-keys', '-t', 'p', 'Enter'); await sleep(3000); term.close(); await sleep(8000);
  record({ name: '33-logged-out', kind: 'note', title: 'Logged out', sessions: sh('loginctl list-sessions --no-legend'), services: sh("sudo systemctl --user -M sam@ list-units 'com.panels*' --no-pager --no-legend"), answers: alive() });
});
term = new Terminal('sam2', { password: pw });
await term.open('sudo login -f sam');
await term.run('34-login-facts', 'echo "$XDG_RUNTIME_DIR"; echo "$PATH"; ls -a ~; loginctl list-sessions --no-legend', { title: 'Facts of the new login' });
await term.run('34-after-login', `systemctl --user --no-pager --no-legend list-units 'com.panels*'; command -v panels codex; panels project list`, { title: 'After a new login' });
await step('35-app-again', async () => { await page.goto(HOME + '/#/workspace/chief-of-staff'); await page.reload(); await sleep(5000); await see('35-app-again', 'The app after a new login'); });
const back = async (command, name, title) => {
  const t = await timed(async () => { sh(command); for (let i = 0; i < 180 && !alive().includes('unfinished_step'); i++) await sleep(500); });
  record({ name, kind: 'note', title, ...t, answers: alive() });
};
await back('sudo systemctl --user -M sam@ restart com.panels.home.service', '36-restart', 'Restart of the service');
await back('sudo systemctl stop user@$(id -u sam).service; sudo systemctl start user@$(id -u sam).service', '37-like-a-reboot', 'All services of the account stopped and started, like a new start of the computer');
await step('38-app-after-restart', async () => { await page.reload(); await sleep(6000); await see('38-app-after-restart', 'The app after the restarts'); });
term.close(); term = new Terminal('sam3', { password: pw }); await term.open('sudo login -f sam');
await term.run('39-install-again', INSTALL, { title: 'The command again on a computer that has it', timeout: 120 });
await term.run('40-remove', '~/.local/share/panels-home/app/bin/panels --help', { title: 'Look for a way to remove, open or stop it' });
writeFileSync(`${OUT}/end.txt`, redact(sh(`sudo cat /home/sam/.stand-in/propose.log; sudo du -sh /home/sam/.local/share/panels /home/sam/.local/share/panels/backends/* ${ROOT}; free -m; ps -u sam -o rss,args | cut -c1-140`)));
await browser.close(); term.close();
process.exit(0);
