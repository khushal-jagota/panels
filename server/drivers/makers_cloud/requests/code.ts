/** The code of a cloud Worker: from GitHub to the checkout of the Ticket, and pull requests. */
import { git_with_copied_settings } from '../../../environments/ticket_scratch/checkout_settings.ts';
import type { Outcome } from './read.ts';
import type { RunProgram } from './run.ts';

const REPOSITORY =
  /^(?:https:\/\/(?:[^@/]+@)?|git@|ssh:\/\/git@)github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/;

export function create_code({ checkout, run }: { checkout: string; run: RunProgram }) {
  const git = (args: readonly string[], before_change?: () => Promise<void>) =>
    git_with_copied_settings(checkout, args, undefined, async (argv, environment) => {
      await before_change?.();
      const { code, stdout, stderr } = await run('git', argv, { environment });
      return { returncode: code ?? 1, stdout, stderr };
    });
  const repository = async () => {
    const { stdout } = await git(['remote', 'get-url', 'origin']);
    return REPOSITORY.exec(stdout.trim())?.[1] ?? null;
  };
  const is_branch = async (name: string) =>
    !name.startsWith('-') && !(await git(['check-ref-format', `refs/heads/${name}`])).returncode;
  const gh = async (args: readonly string[], input?: string) => {
    const { code, stdout, stderr } = await run('gh', args, { input });
    return { ok: code === 0, answer: stdout.trim(), words: `${stdout}\n${stderr}`.trim() };
  };
  const NO_PROJECT = 'Refused: this Ticket has no project on GitHub.';
  return {
    repository,
    async take(branch: string, before_change: () => Promise<void>): Promise<Outcome> {
      if (!(await is_branch(branch))) return 'Refused: this is not the name of a branch.';
      const fetched = await git(
        ['fetch', '--no-tags', 'origin', `refs/heads/${branch}`],
        before_change,
      );
      if (fetched.returncode) return `Git could not get the branch: ${fetched.stderr.trim()}`;
      const moved = await git(['merge', '--ff-only', 'FETCH_HEAD'], before_change);
      if (moved.returncode)
        return `The checkout did not move, because it is not behind this branch: ${moved.stderr.trim()}`;
      const { stdout } = await git(['log', '-1', '--format=%h %s']);
      return { did: `The checkout of the Ticket is now at ${stdout.trim()}` };
    },
    async open_pull_request(
      branch: string,
      { base, title, body }: { base?: string; title?: string; body: string },
      before_change: () => Promise<void>,
    ): Promise<Outcome> {
      if (!base || !title) return 'Refused: the pull request needs --base and --title.';
      if (!(await is_branch(branch)) || !(await is_branch(base)))
        return 'Refused: this is not the name of a branch.';
      const project = await repository();
      if (!project) return NO_PROJECT;
      const there = await gh([
        ...['pr', 'list', '--repo', project, '--head', branch, '--base', base],
        ...['--state', 'open', '--json', 'url', '--jq', '.[0].url // empty'],
      ]);
      if (there.ok && there.answer) return `This pull request is already open: ${there.answer}`;
      await before_change();
      const { ok, words } = await gh(
        [
          ...['pr', 'create', '--repo', project, '--head', branch, '--base', base],
          ...['--title', title, '--body-file', '-'],
        ],
        body,
      );
      return ok ? { did: words } : words;
    },
    /** Merges only `head`. Absent: the commit that the branch holds now. */
    async merge_pull_request(
      number: string,
      head: string | undefined,
      before_change: () => Promise<void>,
    ): Promise<Outcome> {
      if (!/^[1-9]\d{0,9}$/.test(number)) return 'Refused: give the number of the pull request.';
      if (head !== undefined && !/^[0-9a-f]{40}$/.test(head))
        return 'Refused: --head needs the full commit, 40 characters from 0-9 and a-f.';
      const project = await repository();
      if (!project) return NO_PROJECT;
      const look = async () => {
        const { ok, answer, words } = await gh([
          ...['pr', 'view', number, '--repo', project, '--json', 'state,baseRefName,headRefOid'],
          ...['--jq', '.state + " " + .baseRefName + " " + .headRefOid'],
        ]);
        const [, state, target, commit] =
          (ok && /^([A-Z]+) (\S+) ([0-9a-f]{40})$/.exec(answer)) || [];
        return { state, target: target!, commit: commit!, words };
      };
      const before = await look();
      if (!before.state)
        return `Refused: GitHub did not name the target and the commit: ${before.words}`;
      const wanted = head ?? before.commit;
      const merged = ({ target, commit }: typeof before) =>
        commit === wanted
          ? `merged into ${target}, with the commit ${commit}.`
          : `merged into ${target}, but with the commit ${commit} and not with ${wanted}. So something else was merged.`;
      if (before.state === 'MERGED') return `It was already ${merged(before)}`;
      const moved = (commit: string) =>
        `Nothing was merged. The branch holds the commit ${commit} now, and not ${wanted}. Look at the new commit before you merge.`;
      const main = await gh([
        ...['repo', 'view', project, '--json', 'defaultBranchRef'],
        ...['--jq', '.defaultBranchRef.name'],
      ]);
      if (!main.ok || !/^\S+$/.test(main.answer))
        return `Refused: GitHub did not name the default branch: ${main.words}`;
      if (before.target === main.answer)
        return `Refused: ${before.target} is the default branch. Ask your Manager to merge this.`;
      if (before.commit !== wanted) return moved(before.commit);
      await before_change();
      const { words } = await gh([
        ...['pr', 'merge', number, '--repo', project, '--merge', '--match-head-commit', wanted],
      ]);
      const after = await look();
      if (after.state === 'MERGED') return { did: `It is ${merged(after)}` };
      if (!after.state)
        return {
          did: `It is not known if it was merged. Look at the pull request. GitHub said: ${words}\n${after.words}`,
        };
      if (after.commit !== wanted) return moved(after.commit);
      return `Nothing was merged. GitHub said: ${words}`;
    },
  };
}
