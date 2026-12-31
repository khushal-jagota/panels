/**
 * Services that nobody tried with a real account yet, so they are hidden. After a real try, remove
 * its line. An account that a home has already works and shows as before.
 */
const NOT_TRIED: ReadonlySet<string> = new Set(['googlecontacts', 'circleback']);

/** A test home shows all of them with `REGULAR_STAFF_SHOW_UNTRIED_SERVICES=1`. */
export const service_is_shown = (service: string, connected: ReadonlySet<string>): boolean =>
  !NOT_TRIED.has(service) ||
  connected.has(service) ||
  process.env.REGULAR_STAFF_SHOW_UNTRIED_SERVICES === '1';
