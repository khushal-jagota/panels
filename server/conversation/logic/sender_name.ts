/**
 * Historic sender labels are mapped only for display, because stored records keep their old
 * labels.
 */
export function senderName(label: string): string {
  if (['owner', 'Owner', 'You', 'you'].includes(label)) return 'User';
  if (label === 'Chief' || label === 'Chief of Staff') return 'The Boss';
  if (label === 'Panels') return 'Regular Staff';
  if (label === 'Panels deployment recovery') return 'Regular Staff deployment recovery';
  return label;
}
