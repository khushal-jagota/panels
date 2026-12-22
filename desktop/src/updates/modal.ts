import { WebContentsView, type BrowserWindow, type Input, type Event } from 'electron';
import { join } from 'node:path';
import { DESKTOP_UPDATE_URL } from './configuration';

/**
 * Reveal the second renderer only once it has painted; the workspace must not accept input even
 * during that first load.
 */
export function updateModal(window: BrowserWindow, dismiss: () => void) {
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
  view.setVisible(false);
  window.contentView.addChildView(view);
  resize();
  window.on('resize', resize);

  const workspace = window.webContents;
  // Inert content still receives document shortcuts, so block them here; Escape must work even
  // before the offer arrives.
  const blockInput = (event: Event, input: Input) => {
    event.preventDefault();
    if (input.type === 'keyDown' && input.key === 'Escape') dismiss();
  };
  workspace.on('before-input-event', blockInput);
  const inWorkspace = (code: string) => workspace.executeJavaScriptInIsolatedWorld(1, [{ code }]);
  let backdrop: string | null = null;
  return {
    contents,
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
    },
    show() {
      view.setVisible(true);
      contents.focus();
    },
    close() {
      window.off('resize', resize);
      workspace.off('before-input-event', blockInput);
      if (!window.isDestroyed()) {
        window.contentView.removeChildView(view);
        workspace.focus();
        void inWorkspace(`
          document.documentElement.inert = false;
          globalThis.updateFocus?.focus({ preventScroll: true });
          delete globalThis.updateFocus;
        `).catch(error => console.warn('Restore workspace focus:', error));
      }
      if (!contents.isDestroyed()) contents.close();
    },
  };
}
