import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { changedFiles, checkScope } from './check-scope.mjs';

const { BASE_SHA, HEAD_SHA, GITHUB_RUN_ATTEMPT } = process.env;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
let paths = [];
try {
  const [base, head, extra] = git('show', '-s', '--format=%P', 'HEAD').split(' ');
  if (head === HEAD_SHA && !extra) {
    // A synchronize event can still name the base from when the request opened.
    if (base !== BASE_SHA) {
      git('merge-base', '--is-ancestor', BASE_SHA, base);
      const staging = git('rev-list', '--first-parent', BASE_SHA + '..origin/staging');
      if (!staging.split('\n').includes(base)) throw new Error('Unverified staging parent');
    }
    appendFileSync(process.env.GITHUB_OUTPUT, `base=${base}\n`);
    if (GITHUB_RUN_ATTEMPT === '1') paths = changedFiles(base, 'HEAD');
  }
} catch {
  console.log('Could not compare the merged files. Run all checks.');
}
const scope = checkScope(paths);
for (const [name, value] of Object.entries(scope)) {
  appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
const selected = Object.keys(scope).filter(name => scope[name] && scope[name] !== 'none');
appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Selected checks: ${selected.join(', ') || 'documentation only'}\n`);
