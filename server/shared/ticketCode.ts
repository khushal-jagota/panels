/** The repositories of one Ticket, with what their checkouts and GitHub hold. */
export interface TicketCode {
  repositories: TicketCodeRepository[];
  /** What its Project has and this Ticket does not. */
  addable: AddableRepository[];
}
export interface TicketCodeRepository {
  name: string;
  /** Null for a repository that the Ticket does not have, but that has a pull request of it. */
  folder: string | null;
  /** `waiting`: its machine did not answer, so the next start of the Worker gets it. */
  state: 'ready' | 'getting' | 'waiting';
  /** Null while nobody can say, for example before the first start. */
  unpushed_files: number | null;
  pull_requests: CodePullRequest[];
}
export interface AddableRepository {
  name: string;
  /** Why the last attempt to add it failed. */
  failure: string | null;
}
export interface CodePullRequest {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  base_branch: string;
  additions: number;
  deletions: number;
}
