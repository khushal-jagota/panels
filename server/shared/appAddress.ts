/** The scheme of the addresses inside the apps, newest first. Earlier apps know only the last one. */
export const APP_SCHEMES = ['regularstaff', 'panels'] as const;
export type AppScheme = (typeof APP_SCHEMES)[number];
/** What an app that does not name its scheme uses. */
export const EARLIEST_APP_SCHEME: AppScheme = 'panels';

/** The Mac app shows its screens at this origin. */
export const appOrigin = (scheme: AppScheme): string => `${scheme}://app`;
export const APP_ORIGINS: readonly string[] = APP_SCHEMES.map(appOrigin);

/** Whether `location.protocol` belongs to a page of the Mac app. */
export const isAppProtocol = (protocol: string): boolean =>
  APP_SCHEMES.some((scheme) => protocol === `${scheme}:`);
