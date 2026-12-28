// The history of the User's own code: dates, tags and titles of their own saved changes (commits). It asks the program Git.
//
// It looks only at projects in which the User typed messages to an agent this year, and only at commits with the User's own
// Git name or email. It never reads code, the contents of files, the names of branches or the commits of other people.
// No email leaves this file.

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

// A project can hold settings that start a program. Each of these is off here, and Git starts without a shell, a pager or a question.
const OFF = ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.pager=', '-c', 'log.showSignature=false', '-c', 'gpg.program=', '-c', 'gpg.ssh.program=', '-c', 'gpg.x509.program=', '-c', 'core.sshCommand=', '-c', 'core.askPass=', '-c', 'credential.helper=', '-c', 'protocol.allow=never', '-c', 'log.mailmap=false', '-c', 'color.ui=false'];
/** The surroundings of Git, without any GIT_ word that somebody set, and without the network: a missing part is never fetched. */
const around = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:GIT_|SSH_ASKPASS|PAGER$|LESS)/i.test(name))), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_PAGER: '', LC_ALL: 'C' });
function git(folder, ...what) {
  try { return execFileSync('git', [...OFF, '-C', folder, ...what], { cwd: homedir(), env: around(), shell: false, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000, maxBuffer: 1 << 28, windowsHide: true }).trim(); } catch { return ''; }
}
/** Without a .git folder above it, a folder has no history. So a computer without Git never starts it. */
function has_history(folder) { for (let at = resolve(folder); ; at = dirname(at)) { if (existsSync(join(at, '.git'))) return at !== homedir(); if (at === dirname(at) || at === homedir()) return false; } }

/** Reads the projects behind these folders. `folders` is the full path of each one, with how many messages the User typed there.
 *  Returns the projects with their commits, and the name of the project for each folder. */
export function read_code(folders, { from, to }) {
  const projects = new Map(), names = new Map();
  for (const [folder] of [...folders].sort((a, b) => b[1] - a[1]).slice(0, 80)) {
    if (!existsSync(folder) || !has_history(folder)) continue;
    const shared = git(folder, 'rev-parse', '--path-format=absolute', '--git-common-dir'); if (!shared) continue;
    const name = basename(shared) === '.git' ? basename(dirname(shared)) : basename(shared).replace(/\.git$/, ''); if (!name) continue;
    names.set(folder, name); if (projects.has(shared) || dirname(shared) === homedir()) continue;
    const me = git(folder, 'config', 'user.name'), mail = git(folder, 'config', 'user.email').toLowerCase(); if (!mail && !me.includes(' ')) continue;
    const mine = (by, at) => (mail && at.toLowerCase() === mail) || (me.includes(' ') && by === me); // One first name alone can be another person.
    const heads = ['HEAD', 'refs/remotes/origin/HEAD'].filter((one) => git(folder, 'rev-parse', '--verify', '--quiet', one)); if (!heads.length) continue;
    const found = [], own = new Set(); let older = false;
    const wanted = [mail && `--author=<${mail}>`, me.includes(' ') && `--author=${me} <`].filter(Boolean);
    for (const line of git(folder, 'log', ...heads, '--fixed-strings', '--regexp-ignore-case', ...wanted, '--no-show-signature', '--no-notes', '--no-decorate', '--no-patch', '--format=%H%x00%at%x00%an%x00%ae%x00%P%x00%s', '--').split('\n')) {
      const [id, at, by, address, parents = '', title = ''] = line.split('\0'), t = Number(at) * 1000; if (!t || !mine(by, address)) continue;
      own.add(id); if (t < from) older = true; else if (t < to) found.push({ t, title: /^Merge\b/.test(title) ? '' : title, joins: parents.includes(' ') });
    }
    const tags = git(folder, 'for-each-ref', 'refs/tags', '--format=%(refname:lstrip=2)%00%(creatordate:unix)%00%(objectname)%00%(*objectname)%00%(taggeremail)').split('\n').map((line) => line.split('\0')).filter(([, , a, b, by = '']) => own.has(b || a) && (!by || by.toLowerCase() === `<${mail}>`)).map(([tag, at]) => ({ t: Number(at) * 1000, tag })).filter(({ t }) => t >= from && t < to);
    if (found.length) projects.set(shared, { name, older, commits: found.sort((a, b) => a.t - b.t), tags: tags.sort((a, b) => a.t - b.t) });
  }
  return { projects: [...projects.values()], names };
}
