import { dialog, WebContentsView, type BrowserWindow, type Input, type Event } from 'electron';
import { join } from 'node:path';
import { words } from '../this_computer/system';
import { DESKTOP_UPDATE_URL, UPDATE_OPEN_MS } from './configuration';

export function updateModal(window: BrowserWindow, dismiss: (failed: boolean) => void) {
  const view = new WebContentsView({ webPreferences: {
    preload: join(__dirname, '..', 'preload.js'),
    sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } });
  const contents = view.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', event => event.preventDefault());
  const resize = () => {
    const { width, height } = window.getContentBounds();
    view.setBounds({ x: 0, y: 0, width, height });
  };
  // A hidden macOS view can wait forever for the first image decode.
  view.setBackgroundColor('#00000000');
  window.contentView.addChildView(view);
  resize();
  window.on('resize', resize);

  const workspace = window.webContents;
  // Inert content still receives document shortcuts, so block them here; Escape must work even
  // before the offer arrives.
  const blockInput = (event: Event, input: Input) => {
    event.preventDefault();
    if (input.type === 'keyDown' && input.key === 'Escape') dismiss(false);
  };
  workspace.on('before-input-event', blockInput);
  const inWorkspace = (code: string) => workspace.executeJavaScriptInIsolatedWorld(1, [{ code }]);
  const failed = () => dismiss(true);
  const openedAt = Date.now();
  const deadline = setTimeout(failed, UPDATE_OPEN_MS);
  contents.once('render-process-gone', failed);
  function ready() {
    clearTimeout(deadline);
    contents.off('render-process-gone', failed);
  }
  let backdrop: string | null = null;
  return {
    contents, openedAt,
    get backdrop() { return backdrop; },
    async open() {
      const capture = workspace.capturePage();
      const block = inWorkspace(`
        globalThis.updateFocus = document.activeElement;
        document.documentElement.inert = true;
      `);
      const [picture] = await Promise.all([capture, block]);
      if (contents.isDestroyed()) return;
      if (picture.isEmpty()) throw new Error('Empty workspace picture');
      backdrop = picture.toDataURL();
      await contents.loadURL(DESKTOP_UPDATE_URL);
      if (!contents.isDestroyed()) contents.focus();
    },
    ready,
    close(failed = false) {
      ready();
      window.off('resize', resize);
      workspace.off('before-input-event', blockInput);
      if (!window.isDestroyed()) {
        window.contentView.removeChildView(view);
        workspace.focus();
        void inWorkspace(`
          document.documentElement.inert = false;
          globalThis.updateFocus?.focus({ preventScroll: true });
          delete globalThis.updateFocus;
          ${failed ? "!window.dispatchEvent(new Event('regular-staff-update-open-failed', { cancelable: true }));" : 'true;'}
        `).then(said => {
          // The screens of a home from before this app do not hear it.
          if (!said && !window.isDestroyed()) return dialog.showMessageBox(window, {
            type: 'error', message: `Regular Staff could not open the ${words.computer} update. Try again.`, buttons: ['OK'],
          });
        }).catch(error => console.warn('Restore workspace focus:', error));
      }
      if (!contents.isDestroyed()) contents.close();
    },
  };
}
