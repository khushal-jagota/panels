import type { App, BrowserWindow } from 'electron';
import type { DesktopUpdateRun } from './updates/contracts';
import { DESKTOP_UPDATE_URL, UPDATE_PAGE_READY_MS } from './updates/configuration';

/** The opening page. Linux shows it at once, so a start always shows. */
export interface EarlyWindow {
  open(): void;
  /** False after the person closed the window or chose another page. */
  waiting(): boolean;
}

/** A Mac shows the opening page only for a home that takes longer than this. */
const OPENING_PAGE_MS = 1_000;

/**
 * Prepare a page, with the opening page in the window while that is slow. Null: the person closed
 * the opening page or chose another page, so the prepared page must not open.
 */
export async function withOpeningPage<T>(early: EarlyWindow, prepare: () => Promise<T>): Promise<T | null> {
  let shown = false;
  const timer = setTimeout(() => { shown = true; early.open(); }, OPENING_PAGE_MS);
  try {
    const prepared = await prepare();
    return shown && !early.waiting() ? null : prepared;
  } finally { clearTimeout(timer); }
}

/** How long the system gets to answer a request to bring a window forward. */
const FORWARD_MS = 300;

/** Start the local page before any workspace wait. Never replace it when the connection returns. */
export async function openFirstWindow(
  update: DesktopUpdateRun,
  open: (url: string, resume?: () => void) => void,
  prepareWorkspace: () => Promise<string>,
  early: EarlyWindow,
  platform = process.platform,
): Promise<void> {
  if (update.current()) {
    open(DESKTOP_UPDATE_URL, update.resume);
    await prepareWorkspace();
    return;
  }
  if (platform !== 'linux') {
    const workspace = await withOpeningPage(early, prepareWorkspace);
    if (workspace !== null) open(workspace);
    return;
  }
  early.open();
  const workspace = await prepareWorkspace();
  if (early.waiting()) open(workspace);
}

let held: (() => void)[] | undefined;
/** The picture of another app's window comes first. Until the release, a new window waits, and then it opens without the focus. */
export function holdFirstShow(): () => void {
  const mine: (() => void)[] = held = [];
  return () => {
    if (held === mine) held = undefined;
    for (const show of mine.splice(0)) show();
  };
}

/**
 * The one rule for when a new window shows. Electron's first paint can be empty. Only a restored
 * page waits for its own signal. On Wayland, `ready-to-show` often never comes for a hidden window
 * (electron/electron#48859), so a Linux window shows at once, in the color of the page.
 */
export function showWhenReady(window: BrowserWindow, maximized: boolean, resume?: () => void, platform = process.platform): (() => void) | undefined {
  const show = () => {
    if (held) {
      held.push(() => { if (!window.isDestroyed()) window.showInactive(); });
      return;
    }
    if (maximized) window.maximize();
    window.show();
  };
  if (!resume) {
    if (platform === 'linux') show();
    else window.once('ready-to-show', show);
    return;
  }
  let pending = true;
  const reveal = () => {
    if (!pending) return;
    pending = false;
    clearTimeout(timer);
    show();
    resume();
  };
  const timer = setTimeout(reveal, UPDATE_PAGE_READY_MS);
  window.once('closed', () => {
    pending = false;
    clearTimeout(timer);
  });
  return reveal;
}

export function focusWindow(app: App, window: BrowserWindow): void {
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
  app.focus({ steal: true });
}

/**
 * Wayland brings a window forward only for a start that carries the person's click, as the menu's
 * does. A start by script carries none, but a window that opens again comes to the front, as the
 * window of a first start does.
 */
function openAgainIfBehind(window: BrowserWindow): void {
  setTimeout(() => {
    if (window.isDestroyed() || window.isFocused()) return;
    const maximized = window.isMaximized();
    window.hide();
    if (maximized) window.maximize();
    window.show();
    window.focus();
  }, FORWARD_MS);
}

export function handleWindowActivation(app: App, current: () => BrowserWindow | null, reopen: () => void, platform = process.platform): void {
  app.on('activate', () => {
    if (!current()) reopen();
  });
  app.on('second-instance', () => {
    const window = current();
    if (!window) return reopen();
    focusWindow(app, window);
    if (platform === 'linux') openAgainIfBehind(window);
  });
}
