export interface PrincipalValue {
  kind: string;
  id: string;
}
export interface Principal extends PrincipalValue {
  kind: 'owner' | 'chief' | 'manager' | 'ticket' | 'unidentified';
}

export const CHIEF_LABEL = 'The Boss';
export const NO_FURTHER_REVIEW = 'No further review';
export function reviewerLabel(value: PrincipalValue): string {
  switch (value.kind) {
    case 'owner':
      return 'User';
    case 'chief':
      return CHIEF_LABEL;
    case 'ticket':
      return 'Worker';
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
