/** Prefer a provider label. Only format identifiers when a tool supplies no label. */
export function model_name(id: string, label?: string | null): string {
  const name = label?.trim();
  if (name && name !== id) return name;
  if (!id) return 'Tool default';
  return id
    .replace(/\[([^\]]+)\]$/, (_, size: string) => ' (' + size.toUpperCase() + ')')
    .replace(/(\d)-(?=\d(?:\D|$))/g, '$1.')
    .split(/[-_:/\s]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');
}
