import { BrowserWindow, ipcMain, screen } from 'electron';
import { join } from 'node:path';
import { APP_SCHEME } from './app_address';
import type { CaptureNotice, CapturePicture } from './bridge';

const PAGE = `${APP_SCHEME}://capture/`;
type Size = { width: number; height: number };
type View = CapturePicture | CaptureNotice;
export interface Overlay {
  window: BrowserWindow;
  view: View;
  size?: Size;
  /** Where it stands, once the page has said its size. */
  place(size: Size): Electron.Rectangle;
  answered?(yes: boolean): void;
  change(view: CaptureNotice): void;
  move(): void;
  close(): void;
}
const overlays = new Map<number, Overlay>();

/** The overlay that sent this. Only our own page in its main frame counts. */
export function overlayOf(event: Electron.IpcMainInvokeEvent): Overlay {
  const overlay = overlays.get(event.sender.id);
  if (!overlay || event.senderFrame !== event.sender.mainFrame || event.sender.getURL() !== PAGE) throw new Error('Capture expired.');
  return overlay;
}

export function answerOverlays(): void {
  ipcMain.handle('regular-staff:capture-read', event => overlayOf(event).view);
  ipcMain.handle('regular-staff:capture-ready', (event, size?: Size) => {
    const overlay = overlayOf(event);
    overlay.size = size ?? overlay.window.getBounds();
    overlay.move();
    // A notice without a question leaves the keyboard where it is.
    if (overlay.window.isVisible()) return;
    if (overlay.view.kind === 'guide' || overlay.view.kind === 'pill') overlay.window.showInactive();
    else if (overlay.view.kind === 'picture') {
      overlay.window.showInactive();
      overlay.window.focus();
    } else overlay.window.show();
  });
  ipcMain.handle('regular-staff:capture-answer-notice', (event, yes: boolean) => overlayOf(event).answered?.(yes === true));
}

/** A small page of ours over the other apps. It has no app bridge, navigation or connection to a home. */
export async function openOverlay(view: View, place: Overlay['place'], options: { parent?: BrowserWindow; answered?: Overlay['answered']; shown?: () => void; closed?: () => void } = {}): Promise<Overlay> {
  const picture = view.kind === 'picture', floats = view.kind !== 'keys';
  const window = new BrowserWindow({
    ...(picture ? place({ width: 0, height: 0 }) : { width: 480, height: 320 }),
    show: false, type: 'panel', frame: false, skipTaskbar: true, alwaysOnTop: floats, parent: options.parent,
    transparent: true, hasShadow: !picture && floats, roundedCorners: false,
    resizable: false, movable: false, fullscreenable: false, acceptFirstMouse: true, title: 'Show your staff',
    webPreferences: { preload: join(__dirname, 'capture_preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const { id } = window.webContents;
  const overlay: Overlay = {
    window, view, place, answered: options.answered,
    change(next) {
      if (JSON.stringify(next) === JSON.stringify(overlay.view) || window.isDestroyed()) return;
      overlay.view = next;
      window.webContents.send('regular-staff:capture-change', next);
    },
    move() {
      if (!overlay.size || window.isDestroyed()) return;
      const next = overlay.place(overlay.size), now = window.getBounds();
      if (next.x !== now.x || next.y !== now.y || next.width !== now.width || next.height !== now.height) window.setBounds(next);
    },
    close() { if (!window.isDestroyed()) window.destroy(); },
  };
  overlays.set(id, overlay);
  if (options.shown) window.once('show', options.shown);
  window.once('closed', () => { overlays.delete(id); overlay.answered?.(false); options.closed?.(); });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  if (floats) window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  await window.loadURL(PAGE);
  return overlay;
}

export const centeredOn = (target: Electron.Rectangle) => (size: Size): Electron.Rectangle => {
  const { workArea } = screen.getDisplayMatching(target);
  const within = (value: number, start: number, room: number) => Math.round(Math.max(start, Math.min(start + room, value)));
  return { ...size, x: within(target.x + (target.width - size.width) / 2, workArea.x, workArea.width - size.width),
    y: within(target.y + (target.height - size.height) * .4, workArea.y, workArea.height - size.height) };
};
const PILL_TOP = 24;
export const topOf = (target: Electron.Rectangle) => (size: Size): Electron.Rectangle => {
  const { workArea } = screen.getDisplayMatching(target);
  return { ...size, x: Math.round(workArea.x + (workArea.width - size.width) / 2), y: workArea.y + PILL_TOP };
};
