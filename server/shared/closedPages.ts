/** The page of an agent that asks first. `server/files/closed_page/` sends it. */
export const CLOSED_PAGE_ADDRESS = '/files/closed-page.html';

/** From this version on, a page keeps to the header `Connection-Allowlist`. */
const FIRST_CHROMIUM_WITH_ALLOWLIST = 152;
/** Only that header stops each kind of connection. Without it, the scripts of the page do not run. */
export const runs_closed_scripts = (user_agent: string): boolean =>
  Number(/Chrome\/(\d+)/.exec(user_agent)?.[1] ?? 0) >= FIRST_CHROMIUM_WITH_ALLOWLIST;
