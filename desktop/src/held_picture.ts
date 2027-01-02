import { nativeTheme, WebContentsView, type BrowserWindow } from 'electron';
import { SCREENS_READY } from './screens/configuration';
import { ADDRESS_PAGE_HOST, SCREENS_HOST } from './app_scheme';

/** Longest time that the picture stands over a new page. */
const HOLD_LIMIT_MS = 5_000;
const PICTURE_LIMIT_MS = 1_000;
const LOOK_AGAIN_MS = 50;
const OFFICE_SHOWS = `!!document.querySelector('[data-office]')`;
/** `data-office-opens`: the page will open the office by itself, so its first screen does not count.
 *  A page without the web app says why the screens cannot open, so it shows at once. */
const NEW_PAGE_SHOWS = `!!document.querySelector('[data-office="shown"]')
  || ${SCREENS_READY} && !document.documentElement.hasAttribute('data-office-opens')
  || document.readyState === 'complete' && !document.querySelector('[data-svelte-app]')`;

const nothingHeld = (): void => {};
const within = <T>(work: Promise<T>, milliseconds: number): Promise<T | null> => Promise.race([
  work.catch(() => null),
  new Promise<null>((done) => { setTimeout(() => done(null), milliseconds); }),
]);

/**
 * Setup and the screens are two pages, and the person sees one office. When the office shows,
 * keep a picture of it over the window until the new page shows, fails, or takes too long.
 * Call it before the new page loads. It resolves once the picture is up, or without one. If the
 * page then does not load, call the answer: it takes the picture away.
 */
export async function holdOfficePicture(window: BrowserWindow): Promise<() => void> {
  const page = window.webContents;
  if (!window.isVisible() || window.isMinimized()) return nothingHeld;
  if (!await within(page.executeJavaScript(OFFICE_SHOWS), PICTURE_LIMIT_MS)) return nothingHeld;
  const picture = await within(page.capturePage(), PICTURE_LIMIT_MS);
  if (!picture || picture.isEmpty() || window.isDestroyed()) return nothingHeld;

  const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const fill = () => { const { width, height } = window.getContentBounds(); view.setBounds({ x: 0, y: 0, width, height }); };
  view.setVisible(false);
  window.contentView.addChildView(view);
  fill();
  let held = true;
  let look: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    if (!held) return;
    held = false;
    clearTimeout(look);
    clearTimeout(limit);
    window.off('resize', fill);
    window.off('closed', release);
    page.off('did-fail-load', failed);
    page.off('render-process-gone', release);
    page.off('did-navigate', arrived);
    if (!window.isDestroyed()) {
      window.contentView.removeChildView(view);
      // A click on the picture takes the keys away from the page.
      if (window.isFocused()) page.focus();
    }
    view.webContents.close();
  };
  // -3 is a load that a newer one replaced.
  const failed = (_event: unknown, code: number, _reason: string, _url: string, mainFrame: boolean) => { if (mainFrame && code !== -3) release(); };
  const arrived = (_event: unknown, url: string) => {
    clearTimeout(look);
    if (![ADDRESS_PAGE_HOST, SCREENS_HOST].includes(new URL(url).host)) { release(); return; }
    const ask = async () => {
      const shows = await page.executeJavaScript(NEW_PAGE_SHOWS).catch(() => false);
      if (!held) return;
      if (shows) release();
      else look = setTimeout(() => void ask(), LOOK_AGAIN_MS);
    };
    void ask();
  };
  const limit = setTimeout(release, HOLD_LIMIT_MS);
  window.on('resize', fill);
  window.on('closed', release);
  page.on('did-fail-load', failed);
  page.on('render-process-gone', release);
  page.on('did-navigate', arrived);
  const html = `<body style="margin:0;overflow:hidden"><img style="display:block;width:100vw;height:100vh" src="${picture.toDataURL()}">`;
  await within(view.webContents.loadURL('about:blank')
    .then(() => view.webContents.executeJavaScript(`document.write(${JSON.stringify(html)}); document.images[0].decode()`)), PICTURE_LIMIT_MS);
  if (held) view.setVisible(true);
  return release;
}

/**
 * The start of the entry's name belongs to the home and can change. The newest name sorts last.
 * Setup has its own storage, so the choice of Light or Dark in the screens reaches it as the system's.
 */
export async function showScreensAppearanceInSetup(window: BrowserWindow): Promise<void> {
  const choice = await within(window.webContents.executeJavaScript(`localStorage.getItem(Object.keys(localStorage).filter(name => name.endsWith('.appearance')).sort().at(-1))`), PICTURE_LIMIT_MS);
  nativeTheme.themeSource = choice === 'light' || choice === 'dark' ? choice : 'system';
}
