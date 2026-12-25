/** The pull requests of a Ticket. The branch of a Ticket has its ID in the name. */
import type { TicketPullRequest } from '../executor/wire.generated.ts';

const QUERY = `query($search: String!) { search(query: $search, type: ISSUE, first: 50) {
  nodes { ... on PullRequest { number title url state isDraft additions deletions baseRefName
    headRefName repository { nameWithOwner } headRepository { nameWithOwner } } } } }`;

export const ticket_pull_requests_question = (ticket_id: string): string =>
  JSON.stringify({
    query: QUERY,
    variables: { search: `is:pr sort:created-asc head:ticket/${ticket_id}` },
  });
interface FoundPullRequest {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly state: 'OPEN' | 'CLOSED' | 'MERGED';
  readonly isDraft: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly repository: { readonly nameWithOwner: string };
  /** Null when the fork is gone. */
  readonly headRepository: { readonly nameWithOwner: string } | null;
}
export function ticket_pull_requests(ticket_id: string, answer: string): TicketPullRequest[] {
  const found = JSON.parse(answer) as { data: { search: { nodes: FoundPullRequest[] } } };
  // The search also finds branches that only start with these words.
  const of_ticket = new RegExp(`^ticket/${ticket_id}(?![0-9a-z])`);
  return found.data.search.nodes
    .filter(({ headRefName }) => of_ticket.test(headRefName))
    .map((item) => ({
      repository: item.repository.nameWithOwner,
      head_repository: item.headRepository?.nameWithOwner ?? null,
      number: item.number,
      title: item.title,
      url: item.url,
      state:
        item.state === 'MERGED'
          ? 'merged'
          : item.state === 'CLOSED'
            ? 'closed'
            : item.isDraft
              ? 'draft'
              : 'open',
      base_branch: item.baseRefName,
      additions: item.additions,
      deletions: item.deletions,
    }));
}
