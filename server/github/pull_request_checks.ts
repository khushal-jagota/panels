/** The question to GitHub about the checks of many pull requests, and its answer. */
import type { PullRequestCheck, PullRequestChecks } from './check_waits/logic/result.ts';

export interface PullRequestName {
  /** `owner/name` in lower case. */
  readonly repository: string;
  readonly number: number;
}
const URL_FORM = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d{0,8})(?:[/?#].*)?$/i;
export function pull_request_of(url: string): PullRequestName | null {
  const match = URL_FORM.exec(url.trim());
  return match && { repository: match[1]!.toLowerCase(), number: Number(match[2]) };
}
export const pull_request_url = ({ repository, number }: PullRequestName): string =>
  `https://github.com/${repository}/pull/${number}`;

const FIELDS = `state isDraft mergeable mergeStateStatus headRefOid baseRefName
  baseRef { refUpdateRule { requiredStatusCheckContexts } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { totalCount nodes {
    ... on CheckRun { name status conclusion startedAt isRequired(pullRequestNumber: $NUMBER)
      checkSuite { app { slug } workflowRun { event workflow { name } } } }
    ... on StatusContext { context state createdAt isRequired(pullRequestNumber: $NUMBER) }
  } } } } } }`;

export const checks_question = (pulls: readonly PullRequestName[]): string =>
  JSON.stringify({
    query: `{ ${pulls
      .map(({ repository, number }, index) => {
        const [owner, name] = repository.split('/').map((part) => JSON.stringify(part));
        return `p${index}: repository(owner: ${owner}, name: ${name}) { pullRequest(number: ${number}) {
          ${FIELDS.replaceAll('$NUMBER', String(number))} } }`;
      })
      .join('\n')} }`,
  });

interface FoundCheck {
  readonly name?: string;
  readonly status?: string;
  readonly conclusion?: string | null;
  readonly startedAt?: string | null;
  readonly checkSuite?: {
    readonly app: { readonly slug: string } | null;
    readonly workflowRun: {
      readonly event: string;
      readonly workflow: { readonly name: string };
    } | null;
  } | null;
  readonly context?: string;
  readonly state?: string;
  readonly createdAt?: string;
  readonly isRequired: boolean;
}
interface FoundPullRequest {
  readonly state: 'OPEN' | 'CLOSED' | 'MERGED';
  readonly isDraft: boolean;
  readonly mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  readonly mergeStateStatus: string;
  readonly headRefOid: string;
  readonly baseRefName: string;
  readonly baseRef: {
    readonly refUpdateRule: {
      readonly requiredStatusCheckContexts: (string | null)[] | null;
    } | null;
  } | null;
  readonly commits: {
    readonly nodes: {
      readonly commit: {
        readonly statusCheckRollup: {
          readonly contexts: { readonly totalCount: number; readonly nodes: (FoundCheck | null)[] };
        } | null;
      };
    }[];
  };
}
export interface FoundChecks extends PullRequestChecks {
  readonly target_branch: string;
}

function check_state({ status, conclusion, state }: FoundCheck): PullRequestCheck['state'] {
  if (status !== undefined && status !== 'COMPLETED') return 'running';
  const word = conclusion ?? state ?? 'PENDING';
  if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(word)) return 'passed';
  if (['CANCELLED', 'STALE'].includes(word)) return 'cancelled';
  return ['PENDING', 'EXPECTED'].includes(word) ? 'running' : 'failed';
}
/** In the order of the question. Null in the list: the account cannot see that pull request. */
export function checks_answer(count: number, text: string): (FoundChecks | null)[] {
  const { data } = JSON.parse(text) as {
    data?: Record<string, { pullRequest: FoundPullRequest | null } | null> | null;
  };
  if (!data) throw new Error('GitHub did not answer about the checks.');
  return Array.from({ length: count }, (_, index) => {
    const found = data[`p${index}`]?.pullRequest;
    if (!found) return null;
    const contexts = found.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
    // GitHub gives null for a check that this account cannot read.
    const checks = (contexts?.nodes ?? []).filter((check) => check !== null);
    const { mergeStateStatus: merge } = found;
    return {
      state: found.state === 'OPEN' ? 'open' : found.state === 'MERGED' ? 'merged' : 'closed',
      conflicts: found.mergeable === 'UNKNOWN' ? null : found.mergeable === 'CONFLICTING',
      blocked: found.isDraft
        ? 'draft'
        : merge === 'BEHIND'
          ? 'behind'
          : merge === 'BLOCKED'
            ? 'other'
            : null,
      commit: found.headRefOid,
      checks: checks.map((check) => ({
        name: check.name ?? check.context!,
        source: JSON.stringify([
          check.checkSuite?.app?.slug,
          check.checkSuite?.workflowRun?.workflow.name,
          check.checkSuite?.workflowRun?.event,
        ]),
        state: check_state(check),
        required: check.isRequired,
        started_at: check.startedAt ?? check.createdAt ?? null,
      })),
      complete: (contexts?.totalCount ?? 0) <= checks.length,
      required: (found.baseRef?.refUpdateRule?.requiredStatusCheckContexts ?? []).filter(
        (name) => name !== null,
      ),
      target_branch: found.baseRefName,
    };
  });
}
/** GitHub keeps the newer kind of branch rules apart from the older kind, which GraphQL gives. */
export const branch_rules_path = (repository: string, branch: string): string =>
  `/repos/${repository}/rules/branches/${encodeURIComponent(branch)}?per_page=100`;
export function required_by_rules(text: string): string[] {
  const rules = JSON.parse(text) as {
    type: string;
    parameters?: { required_status_checks?: { context: string }[] };
  }[];
  return rules
    .filter(({ type }) => type === 'required_status_checks')
    .flatMap(({ parameters }) => parameters?.required_status_checks ?? [])
    .map(({ context }) => context);
}
