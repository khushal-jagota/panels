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

  const key = [suite, 'full', tree, base, head, image, process.version,
    execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim()];
  if (suite === 'server') {
    const main = git('rev-parse', 'origin/main');
    const pinned = readFileSync('server/environments/updates/installer/testing/release_history.txt', 'utf8').trim();
    if (main !== pinned) return;
    key.push(main);
  }
  return { head, name: key.join('-') };
}

function previous({ head, name }) {
  const workflow = 'typescript-backend.yml';
  // The close event can be newer than the run that tested this head.
  const { workflow_runs: runs } = api(`actions/workflows/${workflow}/runs?event=pull_request&head_sha=${head}&per_page=2`);
  for (const run of runs) {
    if (run.head_repository?.full_name !== repo || run.head_sha !== head ||
        run.path !== '.github/workflows/' + workflow) continue;
    const { artifacts } = api(`actions/runs/${run.id}/artifacts`);
    if (!artifacts.some(a => !a.expired && a.name === name + '-' + run.run_attempt)) continue;
    // Closing a request can stop desktop after the required suites have passed.
    const { jobs } = api(`actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`);
    const prefix = { server: 'server-suite / ', web: 'web-tests / ', browser: 'Browser gates (' }[suite];
    if (jobs.some(job => job.name.startsWith(prefix) && job.conclusion === 'success' &&
        job.steps.some(step => step.name === 'Record the passing suite' && step.conclusion === 'success'))) {
      return run.html_url;
    }
  }
}

try {
  const proof = inputs();
  if (proof && event === 'pull_request') {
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
