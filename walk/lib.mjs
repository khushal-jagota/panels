import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
export const OUT = process.env.WALK_OUT;
mkdirSync(OUT, { recursive: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sh = (cmd, o = {}) => {
  try {
    return execFileSync('bash', ['-c', cmd], { encoding: 'utf8', timeout: 600000, maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'pipe'], ...o });
  } catch (e) {
    return `${e.stdout ?? ''}${e.stderr ?? ''}[exit ${e.status}]`;
  }
};
/** Codes and sign-in addresses must not reach the public files. */
export const redact = (t) => String(t)
  .replace(/\b[A-Z0-9]{4}-[A-Z0-9]{4,5}\b/g, 'XXXX-XXXX')
  .replace(/(https:\/\/[^\s"']*(?:oauth|authorize|device)[^\s"'?]*)\?[^\s"']*/g, '$1?…')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (ip) => (ip === '127.0.0.1' || ip.startsWith('0.') ? ip : 'x.x.x.x'));
export const steps = [];
export function record(step) {
  steps.push(JSON.parse(redact(JSON.stringify(step))));
  writeFileSync(`${OUT}/steps.json`, JSON.stringify(steps, null, 1));
  console.log('STEP', step.name, step.seconds ?? '', step.mb ?? '', step.error ?? '');
}
export const host_rx = () => {
  const dev = sh("ip route show default | awk '{print $5; exit}'").trim();
  return Number(readFileSync(`/sys/class/net/${dev}/statistics/rx_bytes`, 'utf8'));
};
const PROMPT = /^(?:sam@[\w.-]+:~\$|\[sam@[\w.-]+ ~\]\$)/;
/** One terminal window on the virtual display. tmux only types and reads. */
export class Terminal {
  constructor(name, { rx = host_rx, password = '' } = {}) { this.name = name; this.rx = rx; this.password = password; }
  tmux(...a) { return execFileSync('tmux', ['-L', this.name, ...a], { encoding: 'utf8' }); }
  async open(command) {
    writeFileSync(`/tmp/${this.name}.conf`, 'set -g status off\nset -g history-limit 20000\nset -g default-terminal xterm-256color\nset -g escape-time 0\n');
    this.command = command;
    execFileSync('tmux', ['-L', this.name, '-f', `/tmp/${this.name}.conf`, 'new-session', '-d', '-s', 'p', '-x', '112', '-y', '30', command]);
    this.window = spawn('xfce4-terminal', ['--disable-server', '--hide-menubar', '--hide-scrollbar', '--hide-borders', '--font=Ubuntu Mono 14', '--color-bg=#300a24', '--color-text=#ffffff', '--geometry=112x30+0+0', '-T', 'Terminal', '-x', 'tmux', '-L', this.name, 'attach', '-t', 'p'], { stdio: 'ignore', detached: true });
    for (let i = 0; i < 100; i++) { await sleep(300); if (this.lines().some((l) => PROMPT.test(l))) { await sleep(1500); return true; } }
    console.log('NO PROMPT', this.lines().join('\n'));
    return false;
  }
  lines() { return this.tmux('capture-pane', '-p', '-J', '-S', '-2000', '-t', 'p').split('\n').map((l) => l.trimEnd()); }
  text() { return this.lines().join('\n').trimEnd(); }
  shot(name) { sh(`import -display :99 -window root -crop 1130x700+0+0 +repage '${OUT}/${name}.png'`); }
  async clear() { this.tmux('send-keys', '-t', 'p', '-l', 'clear'); this.tmux('send-keys', '-t', 'p', 'Enter'); await sleep(500); this.tmux('clear-history', '-t', 'p'); }
  /** Types a command, answers a password, and notes when each line came. */
  async run(name, command, { title = '', timeout = 600, during = [], clear = true, note } = {}) {
    if (clear) await this.clear();
    const before = this.lines().filter((l) => PROMPT.test(l)).length;
    const rx = this.rx(), started = Date.now(), seen = new Map(), log = [];
    this.tmux('send-keys', '-t', 'p', '-l', command);
    await sleep(300);
    this.tmux('send-keys', '-t', 'p', 'Enter');
    let answered = 0, ended = false, pending = [...during];
    while (Date.now() - started < timeout * 1000) {
      await sleep(200);
      const lines = this.lines(), at = (Date.now() - started) / 1000;
      for (const l of lines) if (l && !seen.has(l)) { seen.set(l, at); log.push(`${at.toFixed(1)}s  ${l}`); }
      const last = lines.filter(Boolean).at(-1) ?? '';
      if (/(?:password for sam|password:|Password:)\s*$/i.test(last) && answered < 3 && last !== this.lastAsk) {
        this.lastAsk = last; answered++; await sleep(300);
        this.shot(`${name}-password`);
        this.tmux('send-keys', '-t', 'p', '-l', this.password); this.tmux('send-keys', '-t', 'p', 'Enter');
      }
      for (const d of pending.filter((d) => at >= d.at)) { pending = pending.filter((x) => x !== d); await d.do(this); }
      if (lines.filter((l) => PROMPT.test(l)).length > before) { ended = true; break; }
    }
    this.lastAsk = '';
    const seconds = (Date.now() - started) / 1000;
    await sleep(500);
    this.shot(name);
    record({ name, title, kind: 'terminal', command, seconds: +seconds.toFixed(1), mb: +((this.rx() - rx) / 1e6).toFixed(1), ended, passwords: answered, text: this.text(), log, note });
    if (!ended) { this.tmux('send-keys', '-t', 'p', 'C-c'); await sleep(1500); }
    return this.text();
  }
  close() { try { this.tmux('kill-server'); } catch {} try { process.kill(-this.window.pid); } catch {} }
}
export const INSTALL = `(panels_setup=$(mktemp) && trap 'rm -f -- "$panels_setup"' EXIT && curl --disable --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --output "$panels_setup" 'https://raw.githubusercontent.com/khushal-jagota/panels/main/scripts/panels_install.py' && python3 "$panels_setup" home)`;
