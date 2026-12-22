/**
 * The list service bundles this list too, so a change here needs a deploy there. The website shows
 * an example until a package here has the same id, for example `coding`.
 */
import { CODING_PACKAGE } from './coding/package.ts';
import type { OfficialPackage } from './contracts.ts';

export const OFFICIAL_PACKAGES: readonly OfficialPackage[] = [
  { id: 'coding', package: CODING_PACKAGE },
];
