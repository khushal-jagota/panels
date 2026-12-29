import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

export function pullRequestBase(eventBase, head) {
  const [base, branch, extra] = git('show', '-s', '--format=%P', 'HEAD').split(' ');
  if (!eventBase || !head || branch !== head || extra) throw new Error('Expected the pull request test merge.');
  // The event can name an older base. Verify the actual first parent against the target branch.
  if (base !== eventBase) {
    git('merge-base', '--is-ancestor', eventBase, base);
    const target = 'refs/remotes/origin/' + process.env.GITHUB_BASE_REF;
    const history = git('rev-list', '--first-parent', eventBase + '..' + target);
    if (!history.split('\n').includes(base)) throw new Error('Unverified pull request base.');
  }
  return base;
}
