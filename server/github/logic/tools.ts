import type { ToolEffect } from '../../shared/connections.ts';
import type { JudgedRequest } from './request.ts';

export interface GitHubTool {
  readonly tool: string;
  readonly description: string;
  readonly effect: ToolEffect;
}
/** The lines in the tool list that only `git` and `gh` use. */
export const PROGRAM_TOOLS = {
  read: {
    tool: 'read_with_git_and_gh',
    description: 'Clone, fetch and read with git and gh.',
    effect: 'read',
  },
  push: {
    tool: 'push_with_git',
    description: 'Push commits, branches and tags with git.',
    effect: 'change',
  },
  delete: {
    tool: 'delete_branch_or_tag_with_git',
    description: 'Delete a branch or a tag with git.',
    effect: 'delete',
  },
  other: {
    tool: 'other_changes_with_gh',
    description: 'Each change with gh that no other line in this list names.',
    effect: 'change',
  },
} as const satisfies Record<string, GitHubTool>;
export const GIT_TOOLS = Object.values(PROGRAM_TOOLS).map((tool) => ({
  ...tool,
  input_schema: { type: 'object' },
}));

/** Changes of `gh` that are also a tool in the list, so one choice covers both. */
const REPOSITORY = '/repos/:/:';
const REST: ReadonlyArray<
  readonly [method: string, path: string, tool: string | readonly string[]]
> = [
  ['POST', '/issues/:/assignees', 'add_issue_assignees'],
  ['DELETE', '/issues/:/assignees', 'remove_issue_assignees'],
  ['POST', '/issues/:/labels', 'add_issue_labels'],
  ['PUT', '/issues/:/labels', 'set_issue_labels'],
  ['DELETE', '/issues/:/labels', 'clear_issue_labels'],
  ['DELETE', '/issues/:/labels/:', 'remove_issue_label'],
  ['PUT', '/issues/:/lock', 'lock_issue'],
  ['DELETE', '/issues/:/lock', 'unlock_issue'],
  ['POST', '/issues/:/reactions', 'create_issue_reaction'],
  ['POST', '/issues/comments/:/reactions', 'create_issue_comment_reaction'],
  ['POST', '/issues/:/comments', 'create_issue_comment'],
  ['PATCH', '/issues/comments/:', 'update_issue_comment'],
  ['DELETE', '/issues/comments/:', 'delete_issue_comment'],
  ['POST', '/issues', 'create_issue'],
  ['PATCH', '/issues/:', 'update_issue'],
  ['PUT', '/collaborators/:', 'add_repository_collaborator'],
  ['DELETE', '/collaborators/:', 'remove_repository_collaborator'],
  ['POST', '/actions/runs/:/cancel', 'cancel_workflow_run'],
  ['POST', '/actions/runs/:/force-cancel', 'cancel_workflow_run'],
  ['POST', '/actions/runs/:/rerun', 'rerun_workflow'],
  ['POST', '/actions/runs/:/rerun-failed-jobs', 'rerun_failed_jobs'],
  ['POST', '/actions/jobs/:/rerun', 'rerun_failed_jobs'],
  ['POST', '/actions/workflows/:/dispatches', 'dispatch_workflow'],
  ['PUT', '/actions/workflows/:/enable', 'enable_workflow'],
  ['PUT', '/actions/workflows/:/disable', 'disable_workflow'],
  ['POST', '/check-runs/:/rerequest', 'rerequest_check_run'],
  ['POST', '/check-suites/:/rerequest', 'rerequest_check_suite'],
  ['POST', '/commits/:/comments', 'create_commit_comment'],
  ['POST', '/statuses/:', 'create_commit_status'],
  ['POST', '/labels', 'create_label'],
  ['PATCH', '/labels/:', 'update_label'],
  ['DELETE', '/labels/:', 'delete_label'],
  ['POST', '/milestones', 'create_milestone'],
  ['PATCH', '/milestones/:', 'update_milestone'],
  ['DELETE', '/milestones/:', 'delete_milestone'],
  ['PUT', '/contents/*', 'create_or_update_file'],
  ['DELETE', '/contents/*', 'delete_file'],
  ['POST', '/pulls', 'create_pull_request'],
  ['PATCH', '/pulls/:', 'update_pull_request'],
  ['PUT', '/pulls/:/merge', 'merge_pull_request'],
  ['PUT', '/pulls/:/update-branch', 'update_pull_request_branch'],
  ['POST', '/pulls/:/requested_reviewers', 'request_pull_request_reviewers'],
  ['DELETE', '/pulls/:/requested_reviewers', 'remove_pull_request_reviewers'],
  ['POST', '/pulls/:/reviews', 'create_pull_request_review'],
  ['POST', '/pulls/:/reviews/:/events', 'submit_pull_request_review'],
  ['PUT', '/pulls/:/reviews/:/dismissals', 'dismiss_pull_request_review'],
  ['DELETE', '/pulls/:/reviews/:', 'delete_pending_pull_request_review'],
  ['POST', '/pulls/:/comments', 'create_pull_request_review_comment'],
  ['POST', '/pulls/:/comments/:/replies', 'reply_pull_request_review_comment'],
  ['PATCH', '/pulls/comments/:', 'update_pull_request_review_comment'],
  ['DELETE', '/pulls/comments/:', 'delete_pull_request_review_comment'],
  ['POST', '/git/refs', 'create_ref'],
  ['PATCH', '/git/refs/*', 'update_ref'],
  ['DELETE', '/git/refs/*', 'delete_ref'],
  ['POST', '/releases', 'create_release'],
  ['POST', '/releases/generate-notes', 'generate_release_notes'],
  ['PATCH', '/releases/:', 'update_release'],
  ['DELETE', '/releases/:', 'delete_release'],
  ['DELETE', '/releases/assets/:', 'delete_release_asset'],
  ['POST', '/forks', 'fork_repository'],
  ['POST', '/merges', 'merge_branch'],
  // It first merges the default branch into the one that it deploys.
  ['POST', '/deployments', ['merge_branch', PROGRAM_TOOLS.other.tool]],
  ['POST', '/merge-upstream', 'sync_fork_branch_with_upstream'],
  ['POST', '/branches/:/rename', 'rename_branch'],
  ['PUT', '/topics', 'replace_repository_topics'],
  ['PATCH', '', 'update_repository'],
  ['DELETE', '', 'delete_repository'],
];
const ALL_REST: typeof REST = [
  ...REST.map(([method, path, tool]) => [method, REPOSITORY + path, tool] as const),
  ['POST', '/user/repos', 'create_repository'],
  ['POST', '/orgs/:/repos', 'create_repository'],
  ['POST', '/repos/:/:/generate', 'create_repository'],
  ['PUT', '/user/starred/:/:', 'star_repository'],
  ['DELETE', '/user/starred/:/:', 'unstar_repository'],
];
const RULES = ALL_REST.map(([method, path, tool]) => ({
  tool,
  request: new RegExp(`^${method} ${path.replaceAll(':', '[^/]+').replace('*', '.+')}/?$`),
}));
/**
 * The names that GitHub gives the same changes in its GraphQL API, which `gh` uses most. A change
 * that can do the work of two lines needs both.
 */
const GRAPHQL: ReadonlyMap<string, string | readonly string[]> = new Map<
  string,
  string | readonly string[]
>([
  ['addComment', 'create_issue_comment'],
  ['updateIssueComment', 'update_issue_comment'],
  ['deleteIssueComment', 'delete_issue_comment'],
  ['addReaction', ['create_issue_reaction', 'create_issue_comment_reaction']],
  ['addLabelsToLabelable', 'add_issue_labels'],
  ['removeLabelsFromLabelable', 'remove_issue_label'],
  ['clearLabelsFromLabelable', 'clear_issue_labels'],
  ['addAssigneesToAssignable', 'add_issue_assignees'],
  ['removeAssigneesFromAssignable', 'remove_issue_assignees'],
  ['replaceActorsForAssignable', ['add_issue_assignees', 'remove_issue_assignees']],
  ['createIssue', 'create_issue'],
  ['convertProjectCardNoteToIssue', 'create_issue'],
  ['updateIssue', 'update_issue'],
  ['closeIssue', 'update_issue'],
  ['reopenIssue', 'update_issue'],
  ['setIssueStatus', 'update_issue'],
  ['updateIssueIssueType', 'update_issue'],
  ['setIssueFieldValue', 'update_issue'],
  ['createIssueFieldValue', 'update_issue'],
  ['updateIssueFieldValue', 'update_issue'],
  ['deleteIssueFieldValue', 'update_issue'],
  ['applyPendingIssueSuggestions', 'update_issue'],
  ['lockLockable', 'lock_issue'],
  ['unlockLockable', 'unlock_issue'],
  ['createLabel', 'create_label'],
  ['updateLabel', 'update_label'],
  ['deleteLabel', 'delete_label'],
  ['createPullRequest', 'create_pull_request'],
  ['revertPullRequest', ['create_pull_request', 'create_ref']],
  ['updatePullRequest', 'update_pull_request'],
  ['closePullRequest', 'update_pull_request'],
  ['reopenPullRequest', 'update_pull_request'],
  ['setPullRequestStatus', 'update_pull_request'],
  ['archivePullRequest', 'update_pull_request'],
  ['unarchivePullRequest', 'update_pull_request'],
  ['markPullRequestReadyForReview', 'update_pull_request'],
  ['convertPullRequestToDraft', 'update_pull_request'],
  ['mergePullRequest', 'merge_pull_request'],
  ['enablePullRequestAutoMerge', 'merge_pull_request'],
  ['enqueuePullRequest', 'merge_pull_request'],
  ['updatePullRequestBranch', 'update_pull_request_branch'],
  ['requestReviews', ['request_pull_request_reviewers', 'remove_pull_request_reviewers']],
  ['requestReviewsByLogin', ['request_pull_request_reviewers', 'remove_pull_request_reviewers']],
  ['rerequestReviews', 'request_pull_request_reviewers'],
  ['requestCopilotCodeReview', 'request_pull_request_reviewers'],
  ['addPullRequestReview', 'create_pull_request_review'],
  ['submitPullRequestReview', 'submit_pull_request_review'],
  ['dismissPullRequestReview', 'dismiss_pull_request_review'],
  ['deletePullRequestReview', 'delete_pending_pull_request_review'],
  [
    'addPullRequestReviewComment',
    ['create_pull_request_review_comment', 'reply_pull_request_review_comment'],
  ],
  ['addPullRequestReviewThread', 'create_pull_request_review_comment'],
  ['addPullRequestReviewThreadReply', 'reply_pull_request_review_comment'],
  ['updatePullRequestReviewComment', 'update_pull_request_review_comment'],
  ['deletePullRequestReviewComment', 'delete_pull_request_review_comment'],
  ['rerequestCheckSuite', 'rerequest_check_suite'],
  ['createRef', 'create_ref'],
  ['createLinkedBranch', 'create_ref'],
  ['updateRef', 'update_ref'],
  ['deleteRef', 'delete_ref'],
  ['updateRefs', ['create_ref', 'update_ref', 'delete_ref']],
  ['mergeBranch', 'merge_branch'],
  ['createDeployment', ['merge_branch', PROGRAM_TOOLS.other.tool]],
  ['createCommitOnBranch', ['create_or_update_file', 'delete_file']],
  ['createRepository', 'create_repository'],
  ['cloneTemplateRepository', 'create_repository'],
  ['updateRepository', 'update_repository'],
  ['archiveRepository', 'update_repository'],
  ['unarchiveRepository', 'update_repository'],
  ['updateRepositoryWebCommitSignoffSetting', 'update_repository'],
  ['updateTopics', 'replace_repository_topics'],
  ['acceptTopicSuggestion', 'replace_repository_topics'],
  ['removeOutsideCollaborator', 'remove_repository_collaborator'],
  ['addStar', 'star_repository'],
  ['removeStar', 'unstar_repository'],
]);
/** Each of these must be in the list of the connector. Without its line there, an Off stops nothing. */
export const MATCHED_TOOLS: readonly string[] = [
  ...new Set([...RULES.map(({ tool }) => tool), ...GRAPHQL.values()].flat()),
].filter((tool) => tool !== PROGRAM_TOOLS.other.tool);
function matching_tools(action: string): string | readonly string[] {
  const by_name = action.replace(/^([A-Z]+) \/repositories\/[^/]+/, '$1 /repos/-/-');
  return (
    GRAPHQL.get(action) ??
    RULES.find(({ request }) => request.test(by_name))?.tool ??
    PROGRAM_TOOLS.other.tool
  );
}
/** The names of the lines in the tool list that one request needs. */
export function tools_of(judged: JudgedRequest): string[] {
  if (judged.kind === 'read') return [PROGRAM_TOOLS.read.tool];
  if (judged.kind !== 'api') {
    // A push that nobody can read can also delete.
    if (!judged.updates.length) return [PROGRAM_TOOLS.push.tool, PROGRAM_TOOLS.delete.tool];
    const deletes = judged.updates.filter(({ after }) => /^0+$/.test(after)).length;
    return [
      ...(deletes > 0 ? [PROGRAM_TOOLS.delete.tool] : []),
      ...(deletes < judged.updates.length ? [PROGRAM_TOOLS.push.tool] : []),
    ];
  }
  // An unclear request has no name, and only the last line fits it.
  const named = [...new Set(judged.actions.flatMap(matching_tools))];
  return named.length ? named : [PROGRAM_TOOLS.other.tool];
}
