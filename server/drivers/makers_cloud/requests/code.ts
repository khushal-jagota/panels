/** The code of a cloud Worker: from GitHub to the checkout of the Ticket, and pull requests. */
import { git_with_copied_settings } from '../../../environments/ticket_scratch/checkout_settings.ts';
import type { RunProgram } from './run.ts';

const REPOSITORY =
  /^(?:https:\/\/(?:[^@/]+@)?|git@|ssh:\/\/git@)github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

export function create_code({ checkout, run }: { checkout: string; run: RunProgram }) {
  const git = (args: readonly string[]) =>
    git_with_copied_settings(checkout, args, undefined, async (argv, environment) => {
      const { code, stdout, stderr } = await run('git', argv, { environment });
      return { returncode: code, stdout, stderr };
    });
  const repository = async () => {
    const { stdout } = await git(['remote', 'get-url', 'origin']);
    return REPOSITORY.exec(stdout.trim())?.[1] ?? null;
  };
  const is_branch = async (name: string) =>
    !name.startsWith('-') && !(await git(['check-ref-format', `refs/heads/${name}`])).returncode;
  const gh = async (args: readonly string[], input?: string) => {
    const { code, stdout, stderr } = await run('gh', args, { input });
    return { ok: code === 0, words: `${stdout}\n${stderr}`.trim() };
  };
  const NO_PROJECT = 'Refused: this Ticket has no project on GitHub.';
  return {
    repository,
    async take(branch: string): Promise<string> {
      if (!(await is_branch(branch))) return 'Refused: this is not the name of a branch.';
      const fetched = await git(['fetch', '--no-tags', 'origin', `refs/heads/${branch}`]);
      if (fetched.returncode) return `Git could not get the branch: ${fetched.stderr.trim()}`;
      const moved = await git(['merge', '--ff-only', 'FETCH_HEAD']);
      if (moved.returncode)
        return `The checkout did not move, because it is not behind this branch: ${moved.stderr.trim()}`;
      const { stdout } = await git(['log', '-1', '--format=%h %s']);
      return `The checkout of the Ticket is now at ${stdout.trim()}`;
    },
    async open_pull_request(
      branch: string,
      { base, title, body }: { base?: string; title?: string; body: string },
    ): Promise<string> {
      if (!base || !title) return 'Refused: the pull request needs --base and --title.';
      if (!(await is_branch(branch)) || !(await is_branch(base)))
        return 'Refused: this is not the name of a branch.';
      const project = await repository();
      if (!project) return NO_PROJECT;
      const there = await gh([
        ...['pr', 'list', '--repo', project, '--head', branch, '--base', base],
        ...['--state', 'open', '--json', 'url', '--jq', '.[0].url // empty'],
      ]);
      if (there.ok && there.words) return `This pull request is already open: ${there.words}`;
      return (
        await gh(
          [
            ...['pr', 'create', '--repo', project, '--head', branch, '--base', base],
            ...['--title', title, '--body-file', '-'],
          ],
          body,
        )
      ).words;
    },
    async merge_pull_request(number: string): Promise<string> {
      if (!/^[1-9]\d{0,9}$/.test(number)) return 'Refused: give the number of the pull request.';
      const project = await repository();
      if (!project) return NO_PROJECT;
      const state = () =>
        gh([
          ...['pr', 'view', number, '--repo', project],
          ...['--json', 'state,baseRefName', '--jq', '.state + " into " + .baseRefName'],
        ]);
      const before = await state();
      if (!before.ok || before.words.startsWith('MERGED')) return before.words;
      const main = await gh([
        ...['repo', 'view', project, '--json', 'defaultBranchRef'],
        ...['--jq', '.defaultBranchRef.name'],
      ]);
      if (!main.ok || !main.words) return `GitHub did not name the default branch: ${main.words}`;
      if (before.words.endsWith(` into ${main.words}`))
        return `Refused: ${main.words} is the default branch. Ask your Manager to merge this.`;
      const merged = await gh(['pr', 'merge', number, '--repo', project, '--merge']);
      return `${merged.words}\nNow: ${(await state()).words}`.trim();
    },
  };
}
