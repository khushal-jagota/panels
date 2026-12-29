// The preload script. It runs in the sandbox, where `require` reaches only Electron's
// own modules, so it imports nothing from this package but types.
import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopWindowState, RegularStaffBridge, ServerSetupView, ThisMacSetupView } from './bridge';

// The same name as `WINDOW_STATE_CHANNEL` in bridge.ts, which the sandbox cannot load.
const WINDOW_STATE_CHANNEL = 'panels:window-state';
const RESUME_CHANNEL = 'panels:resume';
const THIS_MAC_SETUP_CHANNEL = 'panels:this-mac-setup';
const SERVER_SETUP_CHANNEL = 'panels:server-setup';
const SCROLL_END_CHANNEL = 'panels:scroll-end';

// The same channel rule as `bridgeChannel` in bridge.ts, which the sandbox cannot load.
function call<Method extends Exclude<keyof RegularStaffBridge, 'onResume' | 'onThisMacSetup' | 'onServerSetup' | 'onScrollEnd'>>(
  method: Method,
  ...args: Parameters<NonNullable<RegularStaffBridge[Method]>>
): ReturnType<NonNullable<RegularStaffBridge[Method]>> {
  return ipcRenderer.invoke(`panels:${method}`, ...args) as ReturnType<NonNullable<RegularStaffBridge[Method]>>;
}

const bridge: RegularStaffBridge = {
  macUpdateAvailable: () => call('macUpdateAvailable'),
  supportsDesktopUpdate: () => call('supportsDesktopUpdate'),
  desktopUpdateResult: () => call('desktopUpdateResult'),
  desktopUpdatePage: () => call('desktopUpdatePage'),
  desktopUpdate: (action) => call('desktopUpdate', action),
  retryScreens: () => call('retryScreens'),
  localServerAddress: () => call('localServerAddress'),
  returnToServer: () => call('returnToServer'),
  storedServerAddress: () => call('storedServerAddress'),
  liveConnection: () => call('liveConnection'),
  onResume: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, resumedAt: number) => listener(resumedAt);
    ipcRenderer.on(RESUME_CHANNEL, receive);
    return () => { ipcRenderer.removeListener(RESUME_CHANNEL, receive); };
  },
  ...(process.platform === 'linux' && { linuxTailscale: () => call('linuxTailscale') }),
  tailscaleIsOn: () => call('tailscaleIsOn'),
  findTailscaleHomes: () => call('findTailscaleHomes'),
  ...(process.platform === 'darwin' && { openTailscaleApp: () => call('openTailscaleApp') }),
  openHomeSharing: (purpose) => call('openHomeSharing', purpose),
  homeSharingStart: () => call('homeSharingStart'),
  shareThisHome: (asked) => call('shareThisHome', asked),
  swipeBetweenPages: () => call('swipeBetweenPages'),
  onScrollEnd: (listener) => {
    const receive = () => listener();
    ipcRenderer.on(SCROLL_END_CHANNEL, receive);
    return () => { ipcRenderer.removeListener(SCROLL_END_CHANNEL, receive); };
  },
  checkDeviceRemoved: () => call('checkDeviceRemoved'),
  useServerAddress: (address, continueSharing, askThisMac) => call('useServerAddress', address, continueSharing, askThisMac),
  offerThisMac: () => call('offerThisMac'),
  thisMacQuestion: () => call('thisMacQuestion'),
  leaveThisMac: () => call('leaveThisMac'),
  joinThisMac: () => call('joinThisMac'),
  ...(process.platform === 'darwin' && { shareLink: () => call('shareLink') }),
  setUpThisMac: () => call('setUpThisMac'),
  thisMacSetup: () => call('thisMacSetup'),
  onThisMacSetup: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, view: ThisMacSetupView) => listener(view);
    ipcRenderer.on(THIS_MAC_SETUP_CHANNEL, receive);
    return () => { ipcRenderer.removeListener(THIS_MAC_SETUP_CHANNEL, receive); };
  },
  setUpServer: (start) => call('setUpServer', start),
  serverSetup: () => call('serverSetup'),
  cancelServerSetup: () => call('cancelServerSetup'),
  openServerSetupPage: () => call('openServerSetupPage'),
  onServerSetup: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, view: ServerSetupView) => listener(view);
    ipcRenderer.on(SERVER_SETUP_CHANNEL, receive);
    return () => { ipcRenderer.removeListener(SERVER_SETUP_CHANNEL, receive); };
  },
  serverSetupCommand: () => call('serverSetupCommand'),
  findNewServer: (notMine) => call('findNewServer', notMine),
};

contextBridge.exposeInMainWorld('panels', bridge);

// The window's own state, as attributes on the page root. The page styles the top row from
// them: `data-desktop-window` marks the desktop window, `data-window-inactive` dims it while
// another app has focus, and `data-window-full-screen` drops the space for the traffic lights.
// The native window sends the state, because a page focus check also fails when focus moves
// into an artifact frame. The preload runs only in the main frame.
function markWindowState(state: DesktopWindowState): void {
  const root = document.documentElement;
  root.toggleAttribute('data-window-inactive', !state.focused);
  root.toggleAttribute('data-window-full-screen', state.fullScreen);
}

function markDesktopWindow(): void {
  document.documentElement.toggleAttribute('data-desktop-window', true);
}

// Only macOS hides the system title bar, so only there does the page draw its own top row.
if (process.platform === 'darwin') {
  if (document.documentElement) markDesktopWindow();
  else document.addEventListener('readystatechange', markDesktopWindow, { once: true });
}
ipcRenderer.on(WINDOW_STATE_CHANNEL, (_event, state: DesktopWindowState) => markWindowState(state));
