import { APP_PROTOCOL } from '../app_address';
import { workspace, startWorkspace } from '../failures/report';
import type { BrowserWindow, WebContents } from 'electron';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isScreenEntryPath } from '../link_routing';
import { FIRST_PAGE_LIMIT_MS, MAX_SCREEN_LOG_BYTES, SCREEN_READY_POLL_MS, SCREEN_START_TIMEOUT_MS, SCREENS_HOST, SCREENS_READY } from './configuration';
import type { ScreenFailure } from './contracts';
import type { ScreenController } from './controller';

export function isScreensDocument(address: string): boolean {
  if (!address) return false;
  try {
    const url = new URL(address);
    return url.protocol === APP_PROTOCOL && url.host === SCREENS_HOST && isScreenEntryPath(url.pathname);
  } catch { return false; }
}

/**
 * The screens show a page of their own if the home needs a newer app. The home can answer before the first page.
 * A native question then would stand alone and hold back the window, so the answer waits for the page, up to a limit.
 */
export async function screensAskForNewerApp(page: () => WebContents | null, starting: () => boolean): Promise<boolean> {
  let waiting = true;
  const limit = delay(FIRST_PAGE_LIMIT_MS, false, { ref: false }).finally(() => { waiting = false; });
  const answer = async (): Promise<boolean> => {
    for (; waiting; await delay(SCREEN_READY_POLL_MS)) {
      const contents = page();
      if (starting() || contents?.isLoadingMainFrame()) continue;
      if (!contents || !isScreensDocument(contents.getURL())) return false;
      // The page loads the code that sets this mark after the document. Only a ready page without it cannot ask.
      const [asks, ready] = await contents.executeJavaScript(`[document.documentElement.dataset.asksForNewerApp === 'true', ${SCREENS_READY}]`)
        .catch(() => [false, false]);
      if (asks || ready) return asks;
    }
    return false;
  };
  return Promise.race([answer(), limit]);
}

// The failure log must omit the route, the server address and artifact contents.
function logScreenFailure(folder: string, screens: ScreenController, failure: ScreenFailure): void {
  try {
    mkdirSync(folder, { recursive: true });
    const record = { at: new Date().toISOString(), ...failure, startupPending: screens.store.pending, reopening: screens.reopening };
    const file = join(folder, 'screen-failures.jsonl');
    const line = JSON.stringify(record) + '\n';
    const bytes = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (bytes + Buffer.byteLength(line) > MAX_SCREEN_LOG_BYTES) renameSync(file, file + '.1');
    appendFileSync(file, line);
  } catch (error) {
    console.warn('Desktop screen failure log:', error);
  }
}

export function observeScreenStart(window: BrowserWindow, screens: ScreenController, logFolder: string): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let navigation = 0;
  const clear = () => {
    if (timer) clearTimeout(timer);
    if (watchdog) clearTimeout(watchdog);
    timer = undefined;
    watchdog = undefined;
    navigation++;
  };
  const failed = (failure: ScreenFailure) => {
    clear();
    if (screens.acceptsFailure && !window.isDestroyed()) {
      // A network error is not a workspace fault, even after an earlier response.
      if (failure.event !== 'did-fail-load' || [-6, -10, -11, -20].includes(failure.code))
        workspace?.fail(failure.event, failure.event === 'render-process-gone' ? failure.reason : undefined);
    }
    logScreenFailure(logFolder, screens, failure);
    screens.failed(failure);
  };
  window.webContents.on('did-start-navigation', (_event, url, inPlace, mainFrame) => {
    if (!mainFrame || inPlace) return;
    clear();
    startWorkspace(isScreensDocument(url) && screens.acceptsFailure);
    if (!screens.awaitingReady || !isScreensDocument(url)) return;
    const token = navigation;
    watchdog = setTimeout(() => {
      if (token === navigation && screens.awaitingReady && !window.isDestroyed()) {
        failed({ event: 'timeout', reason: 'regularStaffReady' });
      }
    }, SCREEN_START_TIMEOUT_MS);
  });
  window.webContents.on('did-finish-load', () => {
    if (!screens.awaitingReady || !isScreensDocument(window.webContents.getURL())) return;
    const token = navigation;
    const poll = async (): Promise<void> => {
      if (window.isDestroyed() || token !== navigation || !screens.awaitingReady) return;
      try {
        const ready = await window.webContents.executeJavaScript(SCREENS_READY);
        if (token !== navigation) return;
        if (ready) { clear(); screens.ready(); return; }
      } catch { /* A navigation can replace this document during the read. */ }
      if (token === navigation) timer = setTimeout(() => { void poll(); }, SCREEN_READY_POLL_MS);
    };
    void poll();
  });
  window.webContents.on('did-fail-load', (_event, code, _description, url, mainFrame) => {
    if (mainFrame && code !== -3 && isScreensDocument(url)) failed({ event: 'did-fail-load', code });
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    if (isScreensDocument(window.webContents.getURL())) failed({ event: 'render-process-gone', reason: details.reason });
  });
  window.on('closed', clear);
}
