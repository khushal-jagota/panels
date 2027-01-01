import { APP_PROTOCOL } from './app_address';
import { SCREENS_HOST } from './screens/configuration';

export interface PagePermissionRequest {
  permission: string;
  /** An artifact is a frame inside the app page and has the same origin. */
  mainFrame: boolean;
  url: string | undefined;
  /** For `media`: what the page wants to capture. */
  mediaTypes: readonly string[];
  userJustActed: boolean;
}

const APP_PAGE_PERMISSIONS: ReadonlySet<string> = new Set([
  'clipboard-sanitized-write',
  'fullscreen',
  // A voice note keeps the screen awake.
  'screen-wake-lock',
  // The page opens its own live connection to the server, on this Mac or through Tailscale.
  'local-network',
  'local-network-access',
  'loopback-network',
]);

/** Whether a page may use a browser feature. Links to other apps have their own rule in link_routing.ts. */
export function pageMayUse({ permission, mainFrame, url, mediaTypes, userJustActed }: PagePermissionRequest): boolean {
  let page: URL;
  try { page = new URL(url ?? ''); } catch { return false; }
  if (page.protocol !== APP_PROTOCOL) return false;
  if (!mainFrame)
    return page.host === SCREENS_HOST
      && (permission === 'fullscreen' || (permission === 'clipboard-sanitized-write' && userJustActed));
  if (permission === 'media') return mediaTypes.length > 0 && mediaTypes.every((type) => type === 'audio');
  return APP_PAGE_PERMISSIONS.has(permission);
}
