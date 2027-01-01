import { APP_ORIGINS } from './appAddress.ts';

/** Remove home addresses before packing styles or making a local copy of inline HTML. */
export function withoutHome(text: string, home: string, unavailable: () => void): string {
  return [home, ...APP_ORIGINS]
    .reduce((left, address) => left.replaceAll(address, ''), text)
    .replace(/\/files\/page-(?:films|pictures)\/[\w/-]+/g, () => {
      unavailable();
      return 'data:,';
    });
}
