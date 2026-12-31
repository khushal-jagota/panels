import { APP_SCHEME } from './app_address';
import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, screen, systemPreferences } from 'electron';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { bridgeChannel, type CaptureAnswer, type CaptureRequest, type CaptureSend, type CaptureWorker } from './bridge';
import { previewBounds } from './capture_bounds';
import { isScreensDocument } from './screens/observer';
import { readJson, writeJson } from './stored_json';
import { serverScope } from './server_address';
import { screenRecordingReason } from './earlier_app';

const panelUrl = `${APP_SCHEME}://capture/`;
const shortcut = 'Alt+Shift+S';
const preference = 'capture-shortcut.json';
let register: (() => boolean) | undefined;

export function captureMenuItem(): Electron.MenuItemConstructorOptions {
  return {
    label: 'Use ⌥⇧S in Other Apps', type: 'checkbox', checked: globalShortcut.isRegistered(shortcut),
    click: item => {
      if (!item.checked) globalShortcut.unregister(shortcut);
      else if (!register?.()) {
        item.checked = false;
        void dialog.showMessageBox({ message: 'Another app uses Option Shift S. Free the shortcut and try again.' });
        return;
      }
      try { writeJson(preference, item.checked); }
      catch { void dialog.showMessageBox({ message: 'The shortcut setting applies until Regular Staff quits.' }); }
    },
  };
}

async function frontWindow() {
  const { stdout } = await promisify(execFile)(join(process.resourcesPath, '..', 'Helpers', 'front-window'), [], { timeout: 3000 });
  return JSON.parse(stdout) as Electron.Rectangle & { id: number };
}

async function windowPicture() {
  const front = await frontWindow();
  const display = screen.getDisplayMatching(front);
  const ratio = Math.min(display.scaleFactor, 4096 / Math.max(front.width, front.height));
  const sources = await desktopCapturer.getSources({
    types: ['window'], thumbnailSize: { width: Math.ceil(front.width * ratio), height: Math.ceil(front.height * ratio) },
  });
  const image = sources.find(item => item.id.split(':')[1] === String(front.id))?.thumbnail;
  // Never substitute the screen, a window of the same name or a new front window.
  if (!image || image.isEmpty() || (await frontWindow()).id !== front.id) throw new Error('No matching window.');
  return { png: image.toDataURL(), bounds: display.workArea };
}

type Session = {
  panel: BrowserWindow; home: BrowserWindow; scope: ReturnType<typeof serverScope>;
  workers: CaptureWorker[]; png: string; sending: boolean;
};

export function installCapture(current: () => BrowserWindow | null) {
  let session: Session | undefined;
  let busy = false;
  let nextId = 0;
  function screens() {
    const home = current();
    return home && !home.isDestroyed() && isScreensDocument(home.webContents.getURL()) ? home : null;
  }
  function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent, window: BrowserWindow) {
    return !window.isDestroyed() && event.sender === window.webContents && event.senderFrame === event.sender.mainFrame;
  }
  ipcMain.handle(bridgeChannel('capturePreview'), async (event, box: Electron.Rectangle) => {
    const home = screens();
    if (!home?.isFocused() || !trusted(event, home)) throw new Error('Open the preview first.');
    const area = previewBounds(box, event.sender.getZoomFactor(), home.getContentBounds());
    const picture = await event.sender.capturePage(area);
    if (picture.isEmpty() || screens() !== home) throw new Error('Preview closed.');
    return picture.toDataURL();
  });

  if (process.platform !== 'darwin') return;
  function ask(home: BrowserWindow, request: CaptureRequest): Promise<CaptureAnswer> {
    return new Promise(resolve => {
      const id = ++nextId;
      function finish(answer: CaptureAnswer) {
        clearTimeout(timer);
        ipcMain.removeListener('regular-staff:capture-answer', receive);
        resolve(answer);
      }
      function receive(event: Electron.IpcMainEvent, reply: number, answer: CaptureAnswer) {
        if (id === reply && trusted(event, home)) finish(answer);
      }
      const timer = setTimeout(() => finish(null), request.kind === 'send' ? 15000 : 4000);
      ipcMain.on('regular-staff:capture-answer', receive);
      home.webContents.send('regular-staff:capture-request', id, request);
    });
  }
  function active(event: Electron.IpcMainInvokeEvent) {
    if (!session || !trusted(event, session.panel) || event.sender.getURL() !== panelUrl ||
        session.home !== screens() || session.scope !== serverScope()) throw new Error('Capture expired.');
    return session;
  }
  ipcMain.handle('regular-staff:capture-read', event => {
    const { png, workers } = active(event);
    return { png, workers };
  });
  ipcMain.handle('regular-staff:capture-send', async (event, send: CaptureSend) => {
    const view = active(event);
    const worker = view.workers.find(item => item.id === send.worker.id && item.conversation === send.worker.conversation);
    if (view.sending || !worker || !send.png.startsWith('data:image/png;base64,')) throw new Error('Invalid capture.');
    view.sending = true;
    const answer = await ask(view.home, { kind: 'send', send: { ...send, worker } });
    if (answer && !Array.isArray(answer) && answer.status === 'error') view.sending = false;
    return answer ?? { status: 'check' };
  });

  async function open() {
    const home = screens();
    if (busy) return;
    if (!home) {
      void dialog.showMessageBox({ message: 'Open Regular Staff before using the capture shortcut.' });
      return;
    }
    if (session) { session.panel.focus(); return; }
    if (home.isFocused()) { void ask(home, { kind: 'point' }); return; }
    busy = true;
    const scope = serverScope();
    try {
      const workers = await ask(home, { kind: 'workers' });
      if (!Array.isArray(workers) || !workers.length) {
        void dialog.showMessageBox({ message: 'Open a home with an available Worker first.' });
        return;
      }
      const { png, bounds } = await windowPicture();
      if (screens() !== home || serverScope() !== scope || home.isFocused()) return;
      const panel = new BrowserWindow({
        ...bounds, show: false, type: 'panel', frame: false, skipTaskbar: true, alwaysOnTop: true,
        resizable: false, fullscreenable: false, title: 'Show a Worker',
        webPreferences: { preload: join(__dirname, 'capture_preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      session = { panel, home, scope, png, workers, sending: false };
      const close = () => panel.destroy();
      const contents = home.webContents;
      contents.on('did-start-navigation', changed);
      function changed(details: Electron.WebContentsDidStartNavigationEventParams) {
        if (details.isMainFrame && !details.isSameDocument) close();
      }
      home.once('closed', close);
      panel.once('closed', () => {
        home.removeListener('closed', close);
        contents.removeListener('did-start-navigation', changed);
        session = undefined;
      });
      panel.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      panel.webContents.on('will-navigate', event => event.preventDefault());
      panel.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      await panel.loadURL(panelUrl);
      if (!panel.isDestroyed()) panel.show();
    } catch {
      session?.panel.destroy();
      const allowed = systemPreferences.getMediaAccessStatus('screen') === 'granted';
      void dialog.showMessageBox({ message: allowed ? 'Cannot capture the front window. Keep it in front and try again.'
        : 'Allow Screen Recording for Regular Staff in System Settings, then reopen Regular Staff.',
        detail: allowed ? undefined : screenRecordingReason() });
    } finally { busy = false; }
  }
  register = () => globalShortcut.register(shortcut, () => { void open(); });
  if (readJson<boolean>(preference) !== false && !register()) {
    console.warn('Option Shift S is unavailable. Use Point at preview in the Add menu.');
  }
  app.once('will-quit', () => globalShortcut.unregister(shortcut));
}
