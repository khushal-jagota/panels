import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { changedFiles, checkScope } from './check-scope.mjs';

const { BASE_SHA, HEAD_SHA, GITHUB_RUN_ATTEMPT } = process.env;
let paths = [];
try {
  const parents = execFileSync('git', ['show', '-s', '--format=%P', 'HEAD'], { encoding: 'utf8' }).trim();
  if (GITHUB_RUN_ATTEMPT === '1' && parents === `${BASE_SHA} ${HEAD_SHA}`) {
    paths = changedFiles(BASE_SHA, 'HEAD');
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
