/** Present historic sender labels without rewriting message records or sender markers. */
export function senderName(label: string): string {
  if (['owner', 'Owner', 'You', 'you'].includes(label)) return 'User';
  if (label === 'Chief' || label === 'Chief of Staff') return 'The Boss';
  return label;
}
