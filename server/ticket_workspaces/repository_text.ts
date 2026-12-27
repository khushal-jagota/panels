/** What an agent of a Ticket must know about its repositories, when it has or can have several. */
import type { ReadSql } from '../core/database/contracts.ts';
import { readProject } from '../projects/data/index.ts';
import type { Ticket } from '../tickets/contracts.ts';
import { addable_repositories, read_ticket_repositories } from '../tickets/data/repositories.ts';

export function ticket_repositories_text(
  sql: ReadSql,
  ticket: Pick<Ticket, 'id' | 'project_id' | 'starting_branch'>,
  reviewer = false,
): string {
  if (ticket.project_id === null) return '';
  const main = readProject(sql, ticket.project_id).repositories.find(
    ({ ticket_use }) => ticket_use === 'main',
  );
  const further = read_ticket_repositories(sql, ticket.id);
  const addable = addable_repositories(sql, ticket).map(({ name }) => name);
  if (!main || (!further.length && !addable.length)) return '';
  const row = (name: string, folder: string, default_branch: string | null) => {
    const target = default_branch ?? 'its default branch';
    return (
      `- ${name}: the folder ${folder}/.` +
      (reviewer
        ? ''
        : ` Pull request target: ${
            ticket.starting_branch
              ? `${ticket.starting_branch} if this repository has it, or else ${target}`
              : target
          }.`)
    );
  };
  return [
    '\n\n[Ticket repositories]',
    'Each repository has its own Git checkout in the Ticket folder:',
    row(main.name, 'worktree', main.default_branch),
    ...further.map(({ name, default_branch }) => row(name, name, default_branch)),
    ...(reviewer
      ? []
      : [
          ...(addable.length
            ? [
                `The Project also has: ${addable.join(', ')}. If the work needs one, run \`panels ticket repository add <NAME>\`. It waits until the checkout is there. Do not clone it yourself, because Regular Staff saves, moves and cleans up only the checkouts that it made.`,
              ]
            : []),
          'If you change more than one repository, open one pull request in each. Name the others in its description, and write in your proposal in which order they must merge. Before Done, each origin must hold your commits.',
          'If a repository is a fork, give `gh pr create` its address with `--repo`, or the pull request goes to the original.',
        ]),
    '[/Ticket repositories]',
  ].join('\n');
}
