import { model_name } from '../conversation/logic/model_name.ts';
import type { Principal } from './identity.ts';

/** The backend, model and reasoning that an agent Reviewer runs with. */
export interface AgentReviewerChoice {
  readonly backend_key: string;
  /** Absent for the default account of the tool. */
  readonly account_id?: string;
  /** Empty for the default model of the tool. */
  readonly model: string;
  readonly reasoning_effort: string | null;
}

/** The ID is PROGRAM/MODEL/REASONING, or PROGRAM@ACCOUNT/MODEL/REASONING with an account.
 *  A model name can hold a slash, so the first and the last slash divide the three parts. */
export function agentReviewer(choice: AgentReviewerChoice): Principal {
  return {
    kind: 'agent',
    id: `${choice.backend_key}${choice.account_id ? `@${choice.account_id}` : ''}/${choice.model}/${choice.reasoning_effort ?? ''}`,
  };
}
export function agentReviewerChoice(id: string): AgentReviewerChoice | null {
  const first = id.indexOf('/');
  const last = id.lastIndexOf('/');
  if (first < 1 || first === last) return null;
  const [backend_key = '', account_id, ...more] = id.slice(0, first).split('@');
  if (!backend_key || account_id === '' || more.length > 0) return null;
  return {
    backend_key,
    ...(account_id === undefined ? {} : { account_id }),
    model: id.slice(first + 1, last),
    reasoning_effort: id.slice(last + 1) || null,
  };
}
export function agentReviewerName(id: string): string {
  const choice = agentReviewerChoice(id);
  if (choice === null) return 'Agent';
  const [first, ...rest] = model_name(choice.model || choice.backend_key).split(' ');
  // A model name that starts with the name of its tool says it twice, next to the tool's mark.
  if (rest.length && first!.toLowerCase() === choice.backend_key) return rest.join(' ');
  return [first === 'Gpt' ? 'GPT' : first, ...rest].join(' ');
}

/**
 * The agent that reviews one proposal. Its ID names the Ticket, the stage and the chosen agent, so
 * a new round of a stage gets a new one.
 */
export function stageReviewer(ticket_id: string, stage: string, agent: Principal): Principal {
  return { kind: 'reviewer', id: `${ticket_id}/${stage}/${agent.id}` };
}
export function reviewedStage(reviewer_id: string): {
  ticket_id: string;
  stage: string;
  agent: Principal;
} {
  const [ticket_id = '', stage = '', ...agent] = reviewer_id.split('/');
  return { ticket_id, stage, agent: { kind: 'agent', id: agent.join('/') } };
}

/** Who reviews a stage of a Worker type. Only a Ticket knows its Manager, so a type says supervisor. */
export type StageReviewerSetting =
  'none' | 'owner' | 'supervisor' | `${string}/${string}/${string}`;
export function isStageReviewerSetting(value: unknown): value is StageReviewerSetting {
  return (
    typeof value === 'string' &&
    (['none', 'owner', 'supervisor'].includes(value) || agentReviewerChoice(value) !== null)
  );
}
