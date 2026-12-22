/**
 * Historic sender labels are mapped only for display, because stored records keep their old
 * labels.
 */
export function senderName(label: string): string {
  if (['owner', 'Owner', 'You', 'you'].includes(label)) return 'User';
  if (label === 'Chief' || label === 'Chief of Staff') return 'The Boss';
  return label;
}
