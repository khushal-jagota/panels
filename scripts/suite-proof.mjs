import { changedFiles, checkScope } from './check-scope.mjs';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const { GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: repo, GITHUB_OUTPUT: output,
  GITHUB_EVENT_PATH: eventPath, ImageVersion: image } = process.env;
const suite = process.argv[2];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const api = path => JSON.parse(execFileSync('gh', ['api', `repos/${repo}/${path}`], { encoding: 'utf8' }));

// Only a two-parent test merge can match the push. A new base changes the style checks.
function inputs() {
  const [tree, base, head, extra] = git('show', '-s', '--format=%T %P', 'HEAD').split(' ');
  if (!image || !head || extra) return;
  const payload = JSON.parse(readFileSync(eventPath, 'utf8'));
  if (event === 'pull_request') {
    const pr = payload.pull_request;
    if (pr.base.ref !== 'staging' || pr.base.sha !== base || pr.head.sha !== head ||
        pr.head.repo.full_name !== repo) return;
  } else if (event !== 'push' || payload.before !== base || payload.ref !== 'refs/heads/staging') return;

  const scope = checkScope(changedFiles(base, tree))[suite];
  const key = [suite, scope, tree, base, head, image, process.version,
    execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim()];
  if (suite === 'server') {
    const main = git('rev-parse', 'origin/main');
    const pinned = readFileSync('server/environments/updates/installer/testing/release_history.txt', 'utf8').trim();
    if (main !== pinned) return;
    key.push(main);
  }
  return { head, scope, name: key.join('-') };
}

function previous({ head, name }) {
  const workflow = 'typescript-backend.yml';
  const { workflow_runs: runs } = api(`actions/workflows/${workflow}/runs?event=pull_request&head_sha=${head}&per_page=1`);
  const run = runs[0];
  if (!run || run.conclusion !== 'success' || run.head_repository?.full_name !== repo ||
      run.head_sha !== head || run.path !== '.github/workflows/' + workflow) return;
  const { artifacts } = api(`actions/runs/${run.id}/artifacts`);
  if (artifacts.some(a => !a.expired && a.name === name + '-' + run.run_attempt)) return run.html_url;
}

try {
  const proof = inputs();
  if (proof && event === 'pull_request') {
    // A full retry also covers the original selection recorded for the staging push.
    const scope = Number(process.env.GITHUB_RUN_ATTEMPT) > 1 ? 'all' : proof.scope;
    const message = `Selected ${suite} checks: ${scope}`;
    console.log(message);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
    appendFileSync(output, `scope=${scope}\n`);
    writeFileSync(`${process.env.RUNNER_TEMP}/${suite}-proof.txt`, proof.name + '\n');
    appendFileSync(output, `name=${proof.name}\n`);
  } else if (proof) {
    const url = previous(proof);
    if (url) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Use [the passing ${suite} suite](${url}) for this merged tree.\n`);
      appendFileSync(output, 'reuse=true\n');
    }
  }
} catch (error) {
  console.log(`No matching suite result. Run the checks. ${error.message}`);
}
