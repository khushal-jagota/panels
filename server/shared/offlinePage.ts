/** Remove home addresses before packing styles or making a local copy of inline HTML. */
export function withoutHome(text: string, home: string, unavailable: () => void): string {
  return text
    .replaceAll(home, '')
    .replaceAll('panels://app', '')
    .replace(/\/files\/page-(?:films|pictures)\/[\w/-]+/g, () => {
      unavailable();
      return 'data:,';
    });
}
