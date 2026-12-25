#!/home/sam/.local/share/panels-home/app/node/bin/node
// A stand-in for a signed-in Codex. It runs the scripted agent of the repository's tests, gives its
// reply plain words, and files the proposal of a Worker with the real panels command.
const { spawn, spawnSync } = await import('node:child_process');
const { appendFileSync, mkdirSync } = await import('node:fs');
const { createInterface } = await import('node:readline');
const APP = '/home/sam/.local/share/panels-home/app', DIR = '/home/sam/.stand-in';
mkdirSync(DIR, { recursive: true });
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli 0.166.0'); process.exit(0); }
if (args[0] === 'login') { console.log('Logged in (test agent)'); process.exit(0); }
const child = spawn(process.execPath, [APP + '/server/drivers/codex/testing/scripted_app_server.ts', ...args], {
  stdio: ['pipe', 'pipe', 'inherit'],
  env: { ...process.env, UNIT17_TRACE: `${DIR}/trace-${process.pid}.jsonl`, UNIT17_CORE_PROOF: '1', UNIT17_CATALOG_MODEL: 'Test model' },
});
child.on('exit', (code) => process.exit(code ?? 0));
process.on('SIGTERM', () => child.kill('SIGTERM'));
createInterface({ input: child.stdout }).on('line', (line) =>
  process.stdout.write(line.replaceAll('native output', 'This is the test agent. The work is finished.') + '\n'));
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  const step = line.includes('"turn/start"') && /Work ticket (t_\w+).*?It is at Stage '(\w+)'/.exec(line);
  if (step) {
    const text = 'The text now says "Hello, world". One word changed in one file. This proposal comes from the test agent.';
    for (const [a, i] of [[['ticket', 'propose', '--stage', step[2]], text], [['recap'], 'The greeting is changed and waits for review.']]) {
      const r = spawnSync(APP + '/bin/panels', a, { input: i, encoding: 'utf8', env: process.env });
      appendFileSync(DIR + '/propose.log', JSON.stringify({ a, status: r.status, out: r.stdout, err: r.stderr }) + '\n');
    }
  }
  child.stdin.write(line + '\n');
});
input.on('close', () => child.stdin.end());
