/** The page of an agent that asks first. `server/files/closed_page/` sends it. */
export const CLOSED_PAGE_ADDRESS = '/files/closed-page.html';

export const CLOSED_PAGE_POLICY =
  "sandbox allow-scripts allow-forms; default-src data: blob:; style-src 'unsafe-inline' data: blob:; " +
  "frame-src 'none'; object-src 'none'; form-action 'none'; script-src ";
export const LOCAL_SCRIPT_SOURCES = "'unsafe-inline' 'unsafe-eval' data: blob:";

/** The Mac app knows the header `Connection-Allowlist` from 152. In a browser, closed pages are steady from 158. */
const FIRST_CHROMIUM = { mac_app: 152, browser: 158 };
/** Only that header stops each kind of connection. Without it, the scripts of the page do not run. */
export const runs_closed_scripts = (user_agent: string): boolean =>
  Number(/Chrome\/(\d+)/.exec(user_agent)?.[1] ?? 0) >=
  FIRST_CHROMIUM[/ Electron\//.test(user_agent) ? 'mac_app' : 'browser'];
