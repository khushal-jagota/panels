import { CHIEF_ID } from '../../managers/supervisors.ts';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import { is_record as record } from '../../core/records.ts';
import { agentReviewerChoice } from '../../shared/agentReviewer.ts';

export function parse_principal(
  raw: unknown,
  field: string,
  allow_ticket = false,
): Principal | null {
  if (raw == null) return null;
  if (!record(raw) || Object.keys(raw).sort().join(',') !== 'id,kind')
    throw new PlannerError('validation', `${field} must be a principal object with kind and id`, {
      [field]: raw,
    });
  const choices = allow_ticket
    ? 'owner, chief, manager, agent, or ticket'
    : 'owner, chief, manager, or agent';
  if (
    typeof raw.kind !== 'string' ||
    !['owner', 'chief', 'manager', 'agent', ...(allow_ticket ? ['ticket'] : [])].includes(raw.kind)
  )
    throw new PlannerError('validation', `${field} kind must be ${choices}`, { [field]: raw });
  if (typeof raw.id !== 'string')
    throw new PlannerError('validation', `${field} id must be text`, { [field]: raw });
  if (!raw.id || raw.id !== raw.id.trim())
    throw new PlannerError(
      'validation',
      'principal id must be non-empty and must not contain outer whitespace',
      { [field]: raw },
    );
  const singleton = raw.kind === 'owner' ? 'owner' : raw.kind === 'chief' ? 'chief' : null;
  if (singleton !== null && raw.id !== singleton)
    throw new PlannerError('validation', `${raw.kind} principal id must be ${singleton}`, {
      [field]: raw,
    });
  if (raw.kind === 'agent' && agentReviewerChoice(raw.id) === null)
    throw new PlannerError('validation', 'An agent id must be BACKEND/MODEL/REASONING', {
      [field]: raw,
    });
  if (raw.kind === 'manager' && raw.id === CHIEF_ID)
    throw new PlannerError('validation', 'The Boss is named with kind chief', { [field]: raw });
  return { kind: raw.kind, id: raw.id } as Principal;
}
export function parse_manager(raw: unknown): Principal {
  const value = parse_principal(raw, 'manager');
  if (value === null || !['chief', 'manager'].includes(value.kind))
    throw new PlannerError('validation', 'manager must name The Boss or a Manager');
  return value;
}
