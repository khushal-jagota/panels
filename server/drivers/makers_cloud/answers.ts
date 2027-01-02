import type { RunProgram } from './requests/run.ts';
export const ANSWERS = 'regular-staff-answers';
export function answer_project(run: RunProgram) {
  let owner: string | null = null;
  let no_gh = false;
  async function answers_owner(): Promise<string | null> {
    if (owner === null) {
      const { code, stdout, stderr } = await run('gh', ['api', 'user', '--jq', '.login']);
      no_gh = /\bENOENT\b/.test(stderr);
      if (code === 0 && stdout.trim()) owner = stdout.trim();
    }
    return owner;
  }
  /** What must change before a transfer, or null. */
  async function not_private({ make }: { make: boolean }): Promise<string | null> {
    const login = await answers_owner();
    if (login === null)
      return no_gh
        ? 'The program `gh` is missing on the machine of this Ticket. Install the GitHub CLI there, then try again.'
        : 'GitHub did not say which account this project uses. Connect GitHub in Settings, then try again.';
    const { code, stdout, stderr } = await run('gh', [
      ...['api', `repos/${login}/${ANSWERS}`, '--jq', '.private'],
    ]);
    if (code === 0 && stdout.trim() === 'true') return null;
    if (code === 0) return `The project ${ANSWERS} is public. Make it private, then try again.`;
    if (!/404/.test(stderr)) return `GitHub did not say if ${ANSWERS} is private. Try again later.`;
    if (!make) return `The project ${login}/${ANSWERS} is gone. Restart the Worker.`;
    const made = await run('gh', [
      ...['repo', 'create', `${login}/${ANSWERS}`, '--private', '--add-readme'],
      ...['--description', 'The answers of cloud Workers in Regular Staff'],
    ]);
    // Another Ticket can make it at the same moment, so a failure looks again too.
    const wrong = await not_private({ make: false });
    return wrong && made.code !== 0
      ? `GitHub did not make the private project ${ANSWERS}: ${made.stderr.trim()}`
      : wrong;
  }
  return { answers_owner, not_private };
}
