import { agentReviewerName, reviewedStage } from './agentReviewer.ts';

export interface PrincipalValue {
  kind: string;
  id: string;
}
export interface Principal extends PrincipalValue {
  /**
   * An `agent` is a chosen Reviewer. A `reviewer` is that agent at work on one stage of one Ticket.
   * A `subagent` works for the agent that asked for it, and never speaks as that agent.
   */
  kind:
    'owner' | 'chief' | 'manager' | 'ticket' | 'agent' | 'reviewer' | 'subagent' | 'unidentified';
}

/** A person who uses the app. Nobody can link to one, and a page about a person is something else. */
export interface Person {
  readonly kind: 'person';
  readonly id: string;
}
/** Who sent a request. */
export type Asker =
  | Person
  | { readonly kind: 'agent'; readonly agent: Principal; readonly conversation_id: string | null }
  | { readonly kind: 'not_known' };

/** Who can review a stage. The server and the web app both check a Reviewer against this list. */
export const REVIEWER_KINDS = ['owner', 'chief', 'manager', 'agent'] as const;
export type ReviewerKind = (typeof REVIEWER_KINDS)[number];
export function isReviewerKind(value: unknown): value is ReviewerKind {
  return (REVIEWER_KINDS as readonly unknown[]).includes(value);
}

export const CHIEF_LABEL = 'The Boss';
export const SUBAGENT_LABEL = 'Sub-agent';
export const NO_FURTHER_REVIEW = 'No further review';
export function reviewerLabel(value: PrincipalValue): string {
  switch (value.kind) {
    case 'owner':
      return 'User';
    case 'chief':
      return CHIEF_LABEL;
    case 'ticket':
      return 'Worker';
    case 'agent':
      return agentReviewerName(value.id);
    case 'reviewer':
      return agentReviewerName(reviewedStage(value.id).agent.id);
    case 'subagent':
      return SUBAGENT_LABEL;
    default:
      return 'Manager';
  }
}
/**
 * Historic sender labels are mapped only for display, because stored records keep their old
 * labels.
 */
export function senderName(label: string): string {
  if (['owner', 'Owner', 'You', 'you'].includes(label)) return 'User';
  if (label === 'Chief' || label === 'Chief of Staff') return CHIEF_LABEL;
  if (label === 'Panels') return 'Regular Staff';
  if (label === 'Panels deployment recovery') return 'Regular Staff deployment recovery';
  return label;
}
