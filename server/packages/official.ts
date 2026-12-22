/**
 * The official packages. They ship with each release, so a new Panels can offer them without the
 * list service, and only this list gives the official mark. The list service bundles the same
 * list for the website. An id is short and never changes: `{ id: 'coding', package: coding }`.
 */
import type { OfficialPackage } from './contracts.ts';

export const OFFICIAL_PACKAGES: readonly OfficialPackage[] = [];
