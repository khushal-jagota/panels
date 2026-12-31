// The native side of the Regular Staff desktop app.
//
// It holds one server address, serves the screens from the app's own scheme, and forwards
// their requests to that server. It also shows the server's notifications through macOS.
// The pages run in the sandbox with context isolation and no Node. They reach the native
// side only through the bridge in bridge.ts.
import { moveSavedData, noteSavedData } from './saved_data_move';
import { APP_PROTOCOL } from './app_address';
import { linuxDesktop as linux } from './this_computer/platform';
import { TAILSCALE_APP } from './this_computer/mac';
import { words } from './this_computer/system';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  net,
  powerMonitor,
  session,
  shell,
  ShareMenu,
  systemPreferences,
  type IpcMainInvokeEvent,
  type WebContents,
  type MenuItemConstructorOptions,
} from 'electron';
import { existsSync } from 'node:fs';
import { join, parse } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  ADDRESS_PAGE_HOST,
  ADDRESS_PAGE_URL,
  OPENING_HOST,
  OPENING_URL,
  SCREENS_HOST,
  SCREEN_RECOVERY_HOST,
  SCREEN_RECOVERY_URL,
  SCREENS_URL,
  handleAppScheme,
  PACKED,
  forward,
  selectScreenPresentation,
  registerAppScheme,
} from './app_scheme';
import { bridgeChannel, IPHONE_CONNECT_PAGE, RESUME_CHANNEL, SCROLL_END_CHANNEL, SERVER_SETUP_CHANNEL, THIS_MAC_SETUP_CHANNEL, WINDOW_STATE_CHANNEL, type DesktopWindowState, type HomeSharingPurpose, type HomeSharingResult, type ServerAddressResult, type ServerSetupStart, type ServerSetupView, type ThisMacSetupView } from './bridge';
import { readMacTailscale } from './mac_tailscale';
import { readSetupScript } from './server_setup';
import { ServerSetupRun } from './server_setup_run';
import { NewServerWatch, SETUP_SCRIPT_URL, terminalCommand } from './server_setup_terminal';
import { continueHomeMove, homeMoveHere } from './this_computer/home_move';
import { ThisMacQuestion, type KeptQuestion, type OpenQuestion } from './this_computer/question';
import { canJoinHome, removeSetupLeftovers, SETUP_STOP_LIMIT_MS, ThisMacSetup } from './this_computer/setup';
import { lastScreenUrl, rememberLastScreen } from './last_session';
import { homeRequest, movedServer, ownerAnswer, serverIdentity, sharedAddress } from './home_api';
import { readJson, writeJson } from './stored_json';
import { changingServer, compareServer, countServerChange, liveServerAddress, moveToSharedAddress, renamedHome, saidRemovedAt, serverLost, switchServer, type ServerChangeHost } from './server_change';
import { shareHome } from './home_sharing';
import { macSharingSteps, pendingHomeSharing } from './home_sharing_mac';
import { holdNotificationStream, onDeviceRemoved } from './notifications';
import { eraseThisMac, homeRemovedThisMac } from './device_removal';
import { isLoopbackAddress, loadStoredServerAddress, localServerAddress, offersServer, serverAddress, serverScope } from './server_address';
import { BLOCKED_RETRY_MS, DESKTOP_UPDATE_URL } from './updates/configuration';
import { focusWindow, handleWindowActivation, openFirstWindow, showWhenReady, withOpeningPage, type EarlyWindow } from './window_activation';
import { neverHadAddress, noteFirstStart } from './first_start';
import { moveDataFolder } from './data_folder';
import { askForNotificationsAgain, explainMicrophone, insideEarlierApp, removeEarlierApp } from './earlier_app';
import { claimLinuxDataFolder } from './single_instance';
import { rememberWindowPlace, savedWindowBounds } from './window_place';
import { holdOfficePicture, showScreensAppearanceInSetup } from './held_picture';
import { ConfirmedSave } from './updates/failures';
import { enclosedPackage } from './updates/enclosed_package';
import { LinuxVersions } from './updates/linux_versions';
import { linuxPackage, linuxWindowShown } from './updates/linux_package';
import { SETUP_RUNNING, startShellUpdates } from './updates';
import { forgetOtherUpdates, updateStore } from './updates/store';
import { updateModal } from './updates/modal';
import { desktopUpdateRun } from './updates/run';
import { desktopUpdateServer } from './updates/server';
import { prepareApplicationLocation } from './application_location';
import type { DesktopUpdateView, ShellUpdates } from './updates/contracts';
import { DESKTOP_BRIDGE_VERSION } from './bridge_version';
import { readTailscaleStatus, linuxTailscale, tailscaleIsOn } from './tailscale';
import { findTailscaleHomes } from './tailscale_homes';
import { desktopIdentity } from './client_identity';
import { isScreenEntryPath, routeLink, USER_ACTION_INPUTS, userJustActed, type LinkRoute } from './link_routing';
import { pageMayUse } from './page_permissions';
import { ScreenStore } from './screens/store';
import { ScreenController } from './screens/controller';
import { SCREEN_CHECK_INTERVAL_MS } from './screens/configuration';
import { captureMenuItems, installCapture } from './capture';
import { isScreensDocument, observeScreenStart, screensAskForNewerApp } from './screens/observer';
import { reporter, startWorkspace, workspace } from './failures/report';
import { endNetLog, selectFailureLog, netLogIsOn, resumeNetLog, startNetLogForADay, startPowerLog } from './connection_log';

const packagedLinux = app.isPackaged && linux;
const packagedMac = app.isPackaged && process.platform === 'darwin';
let folderProblem: unknown = null;
// Tests give each run its own data folder, so runs share no stored address or window place.
if (process.env.REGULAR_STAFF_DESKTOP_USER_DATA) app.setPath('userData', process.env.REGULAR_STAFF_DESKTOP_USER_DATA);
else if (packagedMac) try {
  if (!moveDataFolder()) app.exit(0);
} catch (error) { folderProblem = error; }
if (!folderProblem) {
  noteFirstStart();
  noteSavedData();
}

// The lock and the confirmation belong to the same user data directory.
// Direct launches can bypass macOS's normal single-instance behavior.
if (packagedMac && !app.requestSingleInstanceLock()) app.exit(0);

if (linux) try {
  if (!claimLinuxDataFolder()) app.exit(0);
} catch (error) { folderProblem = error; }

registerAppScheme();

// Electron places the lights' top-left corner. The lights stand in the sidebar's top card (the
// web app's Stage, --stage-gap 8 and --stage-card-height 44 in assets/tokens.css): the first
// light's left edge 14 inside the card, at x 22, and their centres on the card's centre, y 30.
// A light is 14 tall, so its top is at y 23.
const TRAFFIC_LIGHT_POSITION = { x: 22, y: 23 };

let mainWindow: BrowserWindow | null = null;
let startingFirstWindow = true;
let savedDataMoved = false;
let showRestoredWindow: (() => void) | undefined;
let preparingScreens = 0;
let shellUpdates: ShellUpdates | undefined;
let screens: ScreenController;
let modal: ReturnType<typeof updateModal> | null = null;
let protecting = false;
const confirmedSave = new ConfirmedSave();
let recoveryUrl: string | null = null;
let screenInterval: ReturnType<typeof setInterval> | undefined;
// Set while setup shows its sharing steps for the home on this Mac, and kept for one run.
let sharingPurpose: HomeSharingPurpose | null = null;
let sharingRun: Promise<HomeSharingResult> | null = null;
/** Setup asked about this Mac's new name. It opens by itself only once, so Cancel can show the last session. */
let renameAsked = false;

/** Setting up this Mac or a server, or sharing the home on this Mac. A restart or another page would stop it part way. */
function setupRunning(): boolean {
  return thisMacRun !== null || serverSetup.busy || sharingRun !== null;
}

const packages = packagedLinux ? linuxPackage() : insideEarlierApp ? enclosedPackage() : undefined;

const updateRun = desktopUpdateRun({
  needs: packages?.needs,
  wasRefused: packagedLinux ? LinuxVersions.wasRefused : undefined,
  computer: words.computer, updateApp: words.updateApp,
  address: serverAddress,
  store: updateStore,
  server: () => {
    const address = serverAddress();
    return address ? desktopUpdateServer(address) : null;
  },
  checkMac: async signal => shellUpdates?.checkForOffer(signal) ?? false,
  installMac: (...args) => shellUpdates!.installForUpdate(...args),
  changed: () => {
    Menu.setApplicationMenu(applicationMenu());
    // A restored failure does not poll the bridge. A superseded build must
    // release that window as soon as the server answers, too.
    if (updateRun.view().phase === 'done' && (modal || mainWindow?.webContents.getURL() === DESKTOP_UPDATE_URL))
      returnFromUpdate(updateRun.result()?.completedAt != null);
  },
});

/** Only the setup page hears about a setup. */
function showSetup(channel: string, view: ThisMacSetupView | ServerSetupView): void {
  const contents = mainWindow?.webContents;
  if (!contents || contents.isDestroyed()) return;
  if (new URL(contents.getURL() || ADDRESS_PAGE_URL).host === ADDRESS_PAGE_HOST) contents.send(channel, view);
}

// Setting up Regular Staff on this Mac. Setup shows each change of its state.
const thisMac = new ThisMacSetup({
  localAddress: localServerAddress,
  answers: offersServer,
  moved: movedServer,
  // Node's fetch hands back each redirect, so setup can keep every hop on HTTPS. Electron's refuses them.
  fetch: (url, init) => fetch(url, init),
  changed: (view) => showSetup(THIS_MAC_SETUP_CHANNEL, view),
});
let thisMacRun: Promise<ThisMacSetupView> | null = null;

/** Set up this Mac, or join the run in progress. A new home becomes the server, once. */
function setUpThisMac(): Promise<ThisMacSetupView> {
  thisMacRun ??= (async () => {
    const view = await thisMac.start();
    // After a problem, setup looks again before it connects. This press already answers the text about Remove.
    const connects = view.phase === 'done' || (view.phase === 'found' && saidRemovedAt(view.address));
    if (!connects || !view.address) return view;
    if (updateRun.current())
      return { ...view, phase: 'failed' as const, problem: `Regular Staff runs at ${view.address}. Finish the update, then connect to it.` };
    const result = await switchServer(view.address, serverChangeHost);
    if (!result.ok) return { ...view, phase: 'failed' as const, problem: result.problem };
    await openScreensWindow(lastScreenUrl, true);
    return view;
  })().finally(() => { thisMacRun = null; Menu.setApplicationMenu(applicationMenu()); });
  Menu.setApplicationMenu(applicationMenu());
  return thisMacRun;
}

const THIS_MAC_QUESTION = 'this-mac-question.json';
const question = new ThisMacQuestion({
  canJoin: canJoinHome,
  read: () => readJson<KeptQuestion>(THIS_MAC_QUESTION) ?? {},
  write: (kept) => writeJson(THIS_MAC_QUESTION, kept),
  identity: async (address) => {
    const identity = await serverIdentity(address);
    // A home from before identities is its address.
    return identity.kind === 'known' ? identity.id : identity.kind === 'none' ? address : null;
  },
  request: homeRequest,
  macName: () => desktopIdentity().name,
});
const setupStep = (step: string) => () => `${SCREENS_URL}#/setup/${step}`;

/** Make this Mac a machine of the home, or follow the join in progress. Then open the home. */
function joinThisMac(open: OpenQuestion): Promise<ThisMacSetupView> {
  thisMacRun ??= (async () => {
    const view = await thisMac.join(question.homeToJoin(open));
    if (view.phase !== 'done') return view;
    question.close();
    const machine = question.machine(open);
    await openScreensWindow(machine ? setupStep(`agents?machine=${machine}`) : lastScreenUrl, true);
    return view;
  })().finally(() => { thisMacRun = null; Menu.setApplicationMenu(applicationMenu()); });
  Menu.setApplicationMenu(applicationMenu());
  return thisMacRun;
}

const HOME_ANSWER_TRIES = 12;
const HOME_ANSWER_PAUSE_MS = 3_000;
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// Putting Regular Staff on a server. The work there goes on if the app quits, and a new try joins it.
const serverSetup = new ServerSetupRun({
  request: async () => ({
    script: await readSetupScript(),
    serversFile: join(app.getPath('userData'), 'servers.json'),
    timeZone: timeZone(),
  }),
  openPage: (address) => { void shell.openExternal(address); },
  openHome: async (origin, signal) => {
    // Tailscale gets the certificate at the first request, which can take longer than one check.
    for (let tries = 0; tries < HOME_ANSWER_TRIES && !signal.aborted && !await offersServer(origin); tries++)
      await delay(HOME_ANSWER_PAUSE_MS, undefined, { signal }).catch(() => undefined);
    if (signal.aborted) return 'The setup was canceled before the app opened it.';
    const result = await switchServer(origin, serverChangeHost);
    if (!result.ok) return result.problem;
    await openScreensWindow(lastScreenUrl, true);
    return null;
  },
  changed: (view) => showSetup(SERVER_SETUP_CHANNEL, view),
});

const newServer = new NewServerWatch({
  status: readTailscaleStatus,
  answers: offersServer,
  owns: async (address) => await ownerAnswer(address) === 'owner',
});

function createWindow(resume?: () => void): BrowserWindow {
  const { bounds, maximized } = savedWindowBounds();
  const window = new BrowserWindow({
    ...bounds,
    title: 'Regular Staff',
    // The page colour (`--surface-1`) of the system's theme, so the window does not flash
    // another colour on load. A choice of Light or Dark in Settings takes over at first paint.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121212' : '#fbf8f3',
    // On macOS, no system title bar: the traffic lights sit centred on the app's own 52px top
    // row. Other systems keep their own frame, and the page draws no top row there.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: TRAFFIC_LIGHT_POSITION } : {}),
    // At 720px or less the screens change to the phone layout, which the window never shows.
    minWidth: 900,
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  shellUpdates?.windowChanged();
  if (packagedLinux && startingFirstWindow) window.once('show', () => void linuxWindowShown(window));
  showRestoredWindow = showWhenReady(window, maximized, resume);
  rememberWindowPlace(window);
  rememberLastScreen(window);
  sendLinksToTheBrowser(window);
  observeScreenStart(window, screens, app.getPath('logs'));
  window.webContents.on('did-navigate', (_event, url) => { if (isScreensDocument(url)) nativeTheme.themeSource = 'system'; });
  sendWindowState(window);
  sendScrollEnds(window.webContents);
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
      showRestoredWindow = undefined;
      closeModal();
    }
    shellUpdates?.windowChanged();
  });
  return window;
}

/** The page dims the top row while another app has focus and drops the lights' space in full screen. */
function sendWindowState(window: BrowserWindow): void {
  const send = () => {
    if (window.isDestroyed()) return;
    const state: DesktopWindowState = { focused: window.isFocused(), fullScreen: window.isFullScreen() };
    window.webContents.send(WINDOW_STATE_CHANNEL, state);
  };
  window.on('focus', send);
  window.on('blur', send);
  window.on('enter-full-screen', send);
  window.on('leave-full-screen', send);
  window.webContents.on('dom-ready', send);
}

/** The page sees a scroll's movement, but not fingers that rest and then lift. */
function sendScrollEnds(contents: WebContents): void {
  contents.on('input-event', (_event, input) => {
    if (input.type === 'gestureScrollEnd') contents.send(SCROLL_END_CHANNEL);
  });
}

function openWindow(url: string, resume?: () => void): BrowserWindow {
  mainWindow ??= createWindow(resume);
  const target = recoveryUrl && new URL(url).host === SCREENS_HOST ? recoveryUrl : url;
  void mainWindow.loadURL(target).catch(error => console.warn('Desktop window load:', error));
  return mainWindow;
}

/** Open the screens from anywhere but the start, with the current server copy prepared first. */
async function openScreensWindow(screen: () => string, reconnect = false): Promise<BrowserWindow | null> {
  if (modal || changingServer()) return mainWindow;
  if (updateRun.current()) return openWindow(DESKTOP_UPDATE_URL);
  if (!mainWindow) return reopenWindow(screen, reconnect);
  const asked = screen();
  const page = await openingPage(screen);
  if (page === ADDRESS_PAGE_URL) return openWindow(ADDRESS_PAGE_URL);
  mainWindow ??= createWindow();
  const window = mainWindow;
  preparingScreens++;
  try {
    if (reconnect) await screens.connect();
    else await screens.prepare();
    if (window.isDestroyed() || modal || changingServer()) return null;
    const release = await holdOfficePicture(window);
    if (window.isDestroyed() || modal || changingServer()) { release(); return null; }
    void window.loadURL(recoveryUrl ?? (page === asked ? screen() : page));
    return window;
  } finally { preparingScreens--; }
}

async function reopenWindow(screen: () => string, reconnect: boolean): Promise<BrowserWindow | null> {
  // A background update counts the windows, so make this one before the home answers.
  const window = mainWindow = createWindow();
  let opened = false;
  try {
    const asked = screen();
    const page = await withOpeningPage(earlyWindow, async () => {
      const page = await openingPage(screen);
      if (page === ADDRESS_PAGE_URL) return page;
      preparingScreens++;
      try { await (reconnect ? screens.connect() : screens.prepare()); }
      finally { preparingScreens--; }
      return page === asked ? screen() : page;
    });
    if (page === null || !earlyWindow.waiting() || modal || changingServer()) return null;
    opened = true;
    return openWindow(page);
  } catch (error) {
    if (!earlyWindow.waiting()) throw error;
    opened = true;
    await sayStartFailed(error);
    return null;
  } finally {
    // An empty hidden window would keep the Dock from opening one and hold back a background update.
    if (!opened && !window.isDestroyed() && window.webContents.getURL() === '') window.destroy();
  }
}

/** Show setup in place of the screens. An open page holds drafts and waiting messages in
 *  memory, and it can save or send them again after a clean-up. */
async function leaveScreens(setup = ADDRESS_PAGE_URL): Promise<void> {
  const contents = mainWindow?.webContents;
  if (!contents) return;
  const host = new URL(contents.getURL() || ADDRESS_PAGE_URL).host;
  // The opening page holds nothing, and the start replaces it.
  if (host === OPENING_HOST) return;
  if (host !== ADDRESS_PAGE_HOST || contents.isLoadingMainFrame()) await contents.loadURL(setup);
}

function closeModal(failed = false): void {
  if (!modal) return;
  const previous = modal;
  modal = null;
  previous.close(failed);
  Menu.setApplicationMenu(applicationMenu());
}

function dismissOffer(failed = false): void {
  updateRun.dismiss();
  closeModal(failed);
}

async function openUpdatePage(): Promise<void> {
  if (modal || protecting || updateRun.current()) return;
  const window = mainWindow;
  if (!window || !isScreensDocument(window.webContents.getURL())) {
    openWindow(DESKTOP_UPDATE_URL);
    return;
  }
  const page = updateModal(window, failed => {
    if (modal === page && !protecting && !updateRun.current()) dismissOffer(failed);
  });
  modal = page;
  Menu.setApplicationMenu(applicationMenu());
  try {
    await page.open();
  } catch (error) {
    if (modal !== page) return;
    console.warn('Desktop update page:', error);
    dismissOffer(true);
  }
}

async function confirmUpdate(): Promise<DesktopUpdateView> {
  const offer = updateRun.view();
  if (protecting || offer.phase !== 'offer') return offer;
  if (setupRunning())
    return { phase: 'failed', status: null, mac: false, restored: false, retry: false, detail: SETUP_RUNNING };
  const page = modal;
  if (page) {
    page.ready();
    protecting = true;
    try {
      const saved = await prepareScreenReplacement({ mac: offer.mac === 'available' });
      if (modal !== page) return updateRun.view();
      if (!saved) {
        void cancelScreenReplacement();
        return {
          phase: 'failed', status: null, mac: false, restored: false, retry: false,
          detail: 'Regular Staff could not save edits. Work stays open. Try the update again.',
        };
      }
    } finally { protecting = false; }
  }
  updateRun.confirm();
  return updateRun.view();
}

/** A finished update hands back to the screens, with Updated on their first paint. Only the
 *  load that hands back carries the mark, so no later load can show Updated. */
function withUpdatedMark(url: string): string {
  const next = new URL(url);
  next.searchParams.set('updated', app.getVersion());
  return next.href;
}

/** Confirmed updates need a copy of the edits that survives a restart. */
async function prepareScreenReplacement(update?: { mac: boolean }): Promise<boolean> {
  const window = mainWindow;
  if (!window || !isScreensDocument(window.webContents.getURL())) return !modal;
  try {
    const options = update ? '{ restart: true }' : '';
    const save = () => window.webContents.executeJavaScript(`(window.__regularStaffPrepareScreenReplacement ?? window.__panelsPrepareScreenReplacement)?.(${options})`);
    if (!update) return (await save()) !== false;
    const page = workspace;
    return await confirmedSave.protect(save, reporter(), update.mac, () =>
      mainWindow === window && !window.isDestroyed() && !window.webContents.isDestroyed() && workspace === page);
  } catch (error) {
    console.warn('Desktop screen handoff:', error);
    return false;
  }
}

/** The page of the screens for a home that answers only a newer app. */
async function updateForHome(): Promise<string | null> {
  if (!shellUpdates || modal || protecting || updateRun.current()) return 'Another update runs now.';
  protecting = true;
  try {
    if (!await prepareScreenReplacement({ mac: true })) {
      void cancelScreenReplacement();
      return 'Regular Staff could not save your work for the update.';
    }
  } finally { protecting = false; }
  const refused = await shellUpdates.installForHome();
  if (refused !== null) void cancelScreenReplacement();
  return refused;
}

async function cancelScreenReplacement(): Promise<void> {
  const window = mainWindow;
  if (!window || !isScreensDocument(window.webContents.getURL())) return;
  try {
    await window.webContents.executeJavaScript('(window.__regularStaffCancelScreenReplacement ?? window.__panelsCancelScreenReplacement)?.()');
  } catch (error) { console.warn('Desktop screen handoff cancellation:', error); }
}

/** One check of the server's update status. A confirmation from any device, this Mac included,
 *  starts the Mac part of that update. The check runs with the screen check and after a wake, so a
 *  Mac that was asleep or away from the server picks up the confirmation once it answers again. */
let confirmationCheck: Promise<void> | null = null;
let protectionDialogOpen = false;
let protectAgainAt = 0;
function checkConfirmedUpdate(): void {
  const address = serverAddress();
  if (protecting || setupRunning() || !shellUpdates || !address || confirmationCheck || protectionDialogOpen || Date.now() < protectAgainAt) return;
  confirmationCheck = (async () => {
    let status;
    try { status = await desktopUpdateServer(address, true).status(new AbortController().signal); }
    catch { return; } // The next check asks again.
    if (address !== serverAddress()) return;
    let paused = false;
    const result = await updateRun.adopt(status, async () => {
      if (protecting || (updateRun.current() && updateRun.view().phase !== 'failed')) return false;
      protecting = true;
      paused = true;
      return prepareScreenReplacement({ mac: true });
    }).finally(() => { if (paused) protecting = false; });
    if (result === 'adopted') {
      closeModal();
      if (mainWindow && !mainWindow.isDestroyed()) openWindow(DESKTOP_UPDATE_URL);
      return;
    }
    if (paused) await cancelScreenReplacement();
    if (paused && result === 'unprotected') return offerProtectionRetry();
  })().catch(error => console.warn('Desktop update confirmation:', error))
    .then(tryAgain => {
      confirmationCheck = null;
      if (tryAgain) checkConfirmedUpdate();
    });
}

/** The workspace stays open with its edits. The update waits until Regular Staff can save them.
 *  True when the person chose to try again now. */
async function offerProtectionRetry(): Promise<boolean> {
  protectionDialogOpen = true;
  let response = 1;
  try {
    ({ response } = await dialog.showMessageBox({
      type: 'warning',
      message: 'Regular Staff could not save edits for the update.',
      detail: `Work stays open. The ${words.updateApp} updates after Regular Staff saves it.`,
      buttons: ['Try Again', 'Later'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    }));
  } finally { protectionDialogOpen = false; }
  if (response !== 0) protectAgainAt = Date.now() + BLOCKED_RETRY_MS;
  return response === 0;
}

function returnFromUpdate(updated = false): void {
  closeModal();
  void openScreensWindow(updated ? () => withUpdatedMark(lastScreenUrl()) : lastScreenUrl);
}

/** A click on a notification opens its link in the screens, and brings the window forward. */
/** The home refused this Mac as removed, to a page or to the notification stream. Ask it
 *  again from here, then erase and show the start, also with no window open. */
async function eraseIfRemoved(): Promise<boolean> {
  const address = serverAddress();
  if (!address || !(await homeRemovedThisMac(address))) return false;
  // The home no longer takes this Mac, so a join of it must end before the page changes.
  const joined = question.open(address) !== null;
  if (joined) await thisMac.stop();
  // The answer is about the server that was asked. A change to another one clears the same data.
  if (changingServer() || serverAddress() !== address) return false;
  const removedPage = `${ADDRESS_PAGE_URL}#removed`;
  countServerChange(1, serverChangeHost);
  try {
    // The erase goes on even if setup cannot show, or if a second notice of the removal loads it too.
    await eraseThisMac(() => leaveScreens(removedPage).catch(() => undefined));
    question.forget();
    sharingPurpose = null;
    serverChangeHost.changed();
    // The question already stands on this page, and a new hash alone does not load it again.
    if (joined && mainWindow?.webContents.getURL() === ADDRESS_PAGE_URL)
      mainWindow.webContents.once('did-navigate-in-page', () => mainWindow?.webContents.reload());
    openWindow(removedPage);
    return true;
  } finally { countServerChange(-1, serverChangeHost); }
}

async function openRoute(route: string): Promise<void> {
  const url = new URL(route, SCREENS_URL);
  if (url.protocol !== APP_PROTOCOL || url.host !== SCREENS_HOST) return;
  const window = await openScreensWindow(() => url.href);
  if (window) focusWindow(app, window);
}

/**
 * Where the app opens: the one rule for the start, the menu, the Dock, Cancel, a notification and
 * the end of an update. `screen` is read last, because a change of server resets the last screen.
 */
async function openingPage(screen: () => string): Promise<string> {
  const stored = serverAddress();
  if (!stored) return ADDRESS_PAGE_URL;
  // A sharing that stopped after the home changed: loopback is no owner now, so finish it first.
  // A home that still accepts this Mac directly can save, so its screens open.
  const pending = pendingHomeSharing();
  if (pending?.home === stored && (sharingRun || await ownerAnswer(stored) !== 'owner')) {
    sharingPurpose = pending.purpose;
    return ADDRESS_PAGE_URL;
  }
  // The home has this Mac's old name, so no screen can reach it. Setup asks about the new one.
  if (!renameAsked && await renamedHome()) return ADDRESS_PAGE_URL;
  // The question about this Mac waits for an answer, also after the app was closed.
  const open = question.open(stored);
  if (open) {
    if (thisMacRun || canJoinHome()) return ADDRESS_PAGE_URL;
    // Something else put Regular Staff on this Mac, or a join could not clean up.
    question.close();
    if (open.newHome) return setupStep('model')();
  }
  return screen();
}

/** How a change of server reaches the window and the other parts of the app. */
const serverChangeHost: ServerChangeHost = {
  sharing: () => sharingRun !== null,
  // The first counts from the moment when the app saves edits for an update.
  updating: () => protecting || updateRun.current(),
  screensOpen: () => isScreensDocument(mainWindow?.webContents.getURL() ?? ''),
  leaveScreens: () => leaveScreens(),
  changeCounted: () => Menu.setApplicationMenu(applicationMenu()),
  changed: (followed) => {
    // The app has a home now. A later server is a new search.
    newServer.end();
    void thisMac.dropEarlyDownload();
    // An open question is about the home that was here before.
    question.close();
    selectFailureLog(followed);
    holdNotificationStream(openRoute);
    updateRun.stop();
    forgetOtherUpdates(serverAddress());
    shellUpdates?.serverChanged();
  },
  reopen: () => { void openScreensWindow(lastScreenUrl, true); },
};

/** Share the home on this Mac through Tailscale. The app then uses the new address. */
async function shareHomeOnThisMac(purpose: HomeSharingPurpose, asked: boolean): Promise<HomeSharingResult> {
  const home = serverAddress();
  if (!home || !isLoopbackAddress(home)) return { kind: 'problem', problem: `Regular Staff does not run on this ${words.computer}.` };
  const moved = await movedServer(home);
  if (moved) return moved.movedTo ? { kind: 'moved', address: moved.movedTo } : { kind: 'problem', problem: moved.problem };
  const result = await shareHome(macSharingSteps(home, purpose, (origin) => moveToSharedAddress(origin, serverChangeHost)), asked);
  if (result.kind === 'shared') sharingPurpose = null;
  return result;
}

// Every link the page follows or opens in a new window passes here, and each ends in one of
// five places: the default browser, a page of the app, the app that owns its scheme, nowhere,
// or a message that says why not. link_routing.ts holds the rule.
function sendLinksToTheBrowser(window: BrowserWindow): void {
  watchUserActions(window.webContents);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (!modal) openLink(window, url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (modal) return event.preventDefault();
    const target = new URL(url);
    // Update from the screens: keep a picture of them for the confirm to stand over.
    if (target.href === DESKTOP_UPDATE_URL && isScreensDocument(window.webContents.getURL())) {
      event.preventDefault();
      void openUpdatePage();
      return;
    }
    if (target.protocol === APP_PROTOCOL && (target.host !== SCREENS_HOST || isScreenEntryPath(target.pathname))) return;
    event.preventDefault();
    openLink(window, url);
  });
}

/** When the person last clicked or pressed a key in each window. Only native input counts, so
 *  a page script cannot fake it. */
const lastUserAction = new WeakMap<WebContents, number>();

function watchUserActions(contents: WebContents): void {
  contents.on('input-event', (_event, input) => {
    if (USER_ACTION_INPUTS.has(input.type)) lastUserAction.set(contents, Date.now());
  });
}

function linkRoute(contents: WebContents, link: string): LinkRoute {
  return routeLink(link, {
    serverAddress: serverAddress(),
    screensUrl: SCREENS_URL,
    userJustActed: userJustActed(lastUserAction.get(contents) ?? 0, Date.now()),
  });
}

function openLink(window: BrowserWindow, link: string): void {
  if (window.isDestroyed()) return;
  const route = linkRoute(window.webContents, link);
  switch (route.kind) {
    case 'screen':
      void window.loadURL(route.url);
      return;
    case 'browser':
      shell.openExternal(route.url).catch((error: Error) => refuseLink(window, link, `The browser would not open it: ${error.message}`));
      return;
    case 'app':
      shell.openExternal(route.url).catch((error: Error) => refuseLink(window, link, `No app would open it: ${error.message}`));
      return;
    case 'ignore':
      return;
    case 'refuse':
      refuseLink(window, link, route.reason);
  }
}

/**
 * A frame inside the page, such as an artifact, that navigates to a scheme the browser cannot
 * show asks Electron to open it outside, and Electron asks this permission first. The same
 * rule answers it, so a page script cannot open an app or a refused scheme that way either.
 * page_permissions.ts answers every other permission. Electron grants what no handler refuses, and
 * some features only check, so both handlers are necessary.
 */
function answerPermissionRequests(): void {
  const justActed = (contents: WebContents | null) =>
    contents !== null && userJustActed(lastUserAction.get(contents) ?? 0, Date.now());
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== 'openExternal') {
      const allowed = pageMayUse({
        permission,
        mainFrame: details.isMainFrame,
        url: details.requestingUrl,
        mediaTypes: ('mediaTypes' in details ? details.mediaTypes : undefined) ?? [],
        userJustActed: justActed(contents),
      });
      if (allowed && permission === 'media') void explainMicrophone(BrowserWindow.fromWebContents(contents)!).finally(() => callback(true));
      else callback(allowed);
      return;
    }
    const link = 'externalURL' in details ? details.externalURL : undefined;
    const route = link ? linkRoute(contents, link) : null;
    callback(route?.kind === 'browser' || route?.kind === 'app');
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) => pageMayUse({
    permission,
    mainFrame: details.isMainFrame,
    url: details.requestingUrl ?? origin,
    mediaTypes: details.mediaType ? [details.mediaType] : [],
    userJustActed: justActed(contents),
  }));
}

/** The click had no result the person could see, so say why. */
function refuseLink(window: BrowserWindow, link: string, reason: string): void {
  if (window.isDestroyed()) return;
  void dialog.showMessageBox(window, { type: 'info', message: 'Regular Staff could not open this link.', detail: `${link}\n\n${reason}` });
}

// Setup actions answer only the setup origin. Recovery retry has its own origin below.
// An artifact can invoke the
// parent's bridge as the top app frame, so a frame check alone is not sufficient.
function fromAddressPage(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;
  const url = new URL(frame.url);
  return url.protocol === APP_PROTOCOL && url.host === ADDRESS_PAGE_HOST;
}

// Read-only calls answer the main frame of the app and setup. A frame check alone does not
// keep artifacts out, but these calls give an artifact nothing that its own requests lack.
function fromAppOrAddressPage(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) return false;
  const url = new URL(frame.url);
  return url.protocol === APP_PROTOCOL && [ADDRESS_PAGE_HOST, SCREENS_HOST].includes(url.host);
}

function assertUpdatePage(event: IpcMainInvokeEvent): void {
  const frame = event.senderFrame;
  const owner = modal?.contents ?? mainWindow?.webContents;
  if (!frame || frame !== event.sender.mainFrame || event.sender !== owner || frame.url !== DESKTOP_UPDATE_URL)
    throw new Error(`Only the bundled update page can control ${words.computer} updates.`);
}

function answerBridgeCalls(): void {
  ipcMain.handle(bridgeChannel('macUpdateAvailable'), (event) => {
    if (!fromAppOrAddressPage(event)) return false;
    return shellUpdates?.available() ?? false;
  });
  ipcMain.handle(bridgeChannel('supportsDesktopUpdate'), (event) =>
    fromAppOrAddressPage(event) && shellUpdates !== undefined);
  ipcMain.handle(bridgeChannel('updateForHome'), async (event, install: unknown) => {
    if (!fromAppOrAddressPage(event)) throw new Error('Only the app can ask for its update.');
    return { needs: packages?.needs ?? null, problem: install === true ? await updateForHome() : null };
  });
  ipcMain.handle(bridgeChannel('desktopUpdateResult'), (event) =>
    fromAppOrAddressPage(event) ? updateRun.result() : null);
  ipcMain.handle(bridgeChannel('desktopUpdatePage'), (event) => {
    assertUpdatePage(event);
    return { backdrop: modal?.backdrop ?? null, version: app.getVersion() };
  });
  ipcMain.handle(bridgeChannel('desktopUpdate'), async (event, action: unknown) => {
    assertUpdatePage(event);
    switch (action) {
      case 'open': await updateRun.loadOffer(modal?.openedAt); break;
      case 'ready': if (modal) modal.ready(); else showRestoredWindow?.(); break;
      case 'openFailed':
        if (modal && !protecting && !updateRun.current()) dismissOffer(true);
        break;
      case 'status': break;
      case 'confirm': return confirmUpdate();
      case 'retry': await updateRun.retry(); break;
      case 'dismiss':
        if (protecting) break;
        if (modal && !updateRun.current()) dismissOffer();
        else if (updateRun.dismiss()) returnFromUpdate();
        break;
      default: throw new Error(`Unknown ${words.computer} update action.`);
    }
    return updateRun.view();
  });
  ipcMain.handle(bridgeChannel('retryScreens'), async (event) => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || new URL(frame.url).host !== SCREEN_RECOVERY_HOST
      || new URL(frame.url).protocol !== APP_PROTOCOL) throw new Error('Only recovery can retry screens.');
    await screens.retry();
    return !screens.recovery;
  });
  ipcMain.handle(bridgeChannel('localServerAddress'), (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can read the local address.');
    return localServerAddress();
  });
  ipcMain.handle(bridgeChannel('returnToServer'), (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can return to the server.');
    if (changingServer()) return;
    sharingPurpose = null;
    void openingPage(lastScreenUrl).then(async (page) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      const release = window && await holdOfficePicture(window);
      if (event.sender.isDestroyed() || changingServer()) release?.();
      else void event.sender.loadURL(page);
    });
  });
  if (linux) ipcMain.handle(bridgeChannel('linuxTailscale'), (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can check Tailscale.');
    return linuxTailscale();
  });
  ipcMain.handle(bridgeChannel('tailscaleIsOn'), (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can check Tailscale.');
    return linux ? linuxTailscale().then(state => state === 'on') : tailscaleIsOn();
  });
  ipcMain.handle(bridgeChannel('findTailscaleHomes'), async (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can look for a home on Tailscale.');
    return findTailscaleHomes(await readTailscaleStatus(), offersServer);
  });
  if (!linux) ipcMain.handle(bridgeChannel('openTailscaleApp'), async (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can open Tailscale.');
    await shell.openPath(TAILSCALE_APP);
  });
  // The workspace may only send the person to setup's sharing steps, after a click. Setup runs
  // them, so no workspace page, and no artifact in it, reads Tailscale or changes the server.
  ipcMain.handle(bridgeChannel('openHomeSharing'), async (event, purpose: unknown) => {
    if (!fromAppOrAddressPage(event) || new URL(event.senderFrame!.url).host !== SCREENS_HOST)
      throw new Error('Only the app can open sharing.');
    if (purpose !== 'iphone' && purpose !== 'computer') throw new Error('Unknown sharing purpose.');
    if (!userJustActed(lastUserAction.get(event.sender) ?? 0, Date.now())) return false;
    if (modal || updateRun.current() || changingServer() || !isLoopbackAddress(serverAddress())) return false;
    sharingPurpose = purpose;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) await showScreensAppearanceInSetup(window);
    const release = window && await holdOfficePicture(window);
    if (event.sender.isDestroyed() || modal || changingServer()) { release?.(); sharingPurpose = null; return false; }
    void event.sender.loadURL(ADDRESS_PAGE_URL);
    return true;
  });
  ipcMain.handle(bridgeChannel('homeSharingStart'), async (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can read the sharing purpose.');
    if (sharingPurpose) return { purpose: sharingPurpose, resuming: pendingHomeSharing() !== null };
    const rename = await renamedHome();
    renameAsked ||= rename !== null;
    return rename ? { purpose: 'rename', resuming: false, rename } : null;
  });
  ipcMain.handle(bridgeChannel('shareThisHome'), async (event, asked: unknown) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can share the home.');
    if (!sharingPurpose) throw new Error('Open sharing from Add iPhone or Add a machine.');
    if (updateRun.current()) throw new Error('Finish the update before sharing.');
    if (changingServer()) throw new Error('Wait for the change of server to finish.');
    const purpose = sharingPurpose;
    sharingRun ??= shareHomeOnThisMac(purpose, asked === true)
      .finally(() => { sharingRun = null; Menu.setApplicationMenu(applicationMenu()); });
    Menu.setApplicationMenu(applicationMenu());
    const result = await sharingRun;
    // After a new name, setup first says what the other devices need.
    if (result.kind === 'shared' && purpose !== 'rename' && !event.sender.isDestroyed()) await openScreensWindow(lastScreenUrl, true);
    return result;
  });
  ipcMain.handle(bridgeChannel('storedServerAddress'), (event) => {
    if (!fromAppOrAddressPage(event)) throw new Error('Only the app can read the server address.');
    return serverAddress();
  });
  ipcMain.handle(bridgeChannel('homeMove'), (event) => {
    if (!fromAppOrAddressPage(event)) throw new Error('Only the app can read the state of the home.');
    return homeMoveHere();
  });
  ipcMain.handle(bridgeChannel('continueHomeMove'), async (event) => {
    if (!fromAppOrAddressPage(event)) throw new Error('Only the app can start the move of the home.');
    if (!userJustActed(lastUserAction.get(event.sender) ?? 0, Date.now())) throw new Error('Only a click can start the move of the home.');
    if (homeMoveHere()?.state === 'stopped') await continueHomeMove();
  });
  ipcMain.handle(bridgeChannel('showHomeMoveReport'), (event) => {
    if (!fromAppOrAddressPage(event)) throw new Error('Only the app can show the report of the move.');
    const move = homeMoveHere();
    if (move?.state === 'stopped') shell.showItemInFolder(move.report);
  });
  ipcMain.handle(bridgeChannel('swipeBetweenPages'), (event) =>
    fromAppOrAddressPage(event) && process.platform === 'darwin' && systemPreferences.isSwipeTrackingFromScrollEventsEnabled());
  ipcMain.handle(bridgeChannel('liveConnection'), async (event) => {
    if (!fromAppOrAddressPage(event)) throw new Error('Only the app can open a live connection.');
    const address = await liveServerAddress(serverChangeHost);
    return address ? { address, identity: desktopIdentity() } : null;
  });
  ipcMain.handle(bridgeChannel('setUpThisMac'), (event) => {
    if (!fromAddressPage(event)) throw new Error(`Only setup can set up this ${words.computer}.`);
    if (updateRun.current()) throw new Error(`Finish the update before setting up this ${words.computer}.`);
    return setUpThisMac();
  });
  ipcMain.handle(bridgeChannel('thisMacSetup'), (event) => {
    if (!fromAddressPage(event)) throw new Error(`Only setup can read the setup of this ${words.computer}.`);
    return thisMac.view();
  });
  ipcMain.handle(bridgeChannel('setUpServer'), (event, start: ServerSetupStart) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can set up a server.');
    if (updateRun.current()) throw new Error('Finish the update before setting up a server.');
    // An error must not quote what arrived, because it can hold the password.
    if (typeof start?.address !== 'string' || typeof start.password !== 'string') throw new Error('Setup needs an address.');
    void thisMac.dropEarlyDownload();
    const run = serverSetup.start({ address: start.address.trim(), password: start.password, acceptedKey: start.acceptedKey })
      .finally(() => { Menu.setApplicationMenu(applicationMenu()); });
    Menu.setApplicationMenu(applicationMenu());
    return run;
  });
  ipcMain.handle(bridgeChannel('serverSetup'), (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can read the setup of a server.');
    return serverSetup.view();
  });
  ipcMain.handle(bridgeChannel('cancelServerSetup'), (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can cancel the setup of a server.');
    serverSetup.cancel();
  });
  ipcMain.handle(bridgeChannel('openServerSetupPage'), (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can open this page.');
    serverSetup.openPage();
  });
  ipcMain.handle(bridgeChannel('serverSetupCommand'), async (event) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can read the setup command.');
    const [mac, script] = await Promise.all([
      readMacTailscale(),
      net.fetch(SETUP_SCRIPT_URL, { method: 'HEAD', signal: AbortSignal.timeout(5_000) }).then((answer) => answer.ok, () => false),
    ]);
    if (!mac || !script) return null;
    const command = terminalCommand(mac, timeZone());
    return await newServer.begin(command, mac) ? command : null;
  });
  ipcMain.handle(bridgeChannel('findNewServer'), (event, notMine: string[] | undefined) => {
    if (!fromAddressPage(event)) throw new Error('Only setup can look for a new server.');
    return newServer.look(notMine);
  });
  // A page of the home can only show the question. The answer comes from the setup page, so no
  // workspace page, and no artifact in it, installs anything on this Mac.
  ipcMain.handle(bridgeChannel('offerThisMac'), async (event) => {
    if (!fromAppOrAddressPage(event) || new URL(event.senderFrame!.url).host !== SCREENS_HOST)
      throw new Error(`Only the app can ask about this ${words.computer}.`);
    const address = serverAddress();
    if (modal || updateRun.current() || changingServer() || setupRunning() || !address || isLoopbackAddress(address)) return false;
    // The home asks after a click. An artifact on its page cannot take the person away by itself.
    if (!userJustActed(lastUserAction.get(event.sender) ?? 0, Date.now())) return false;
    if (!await question.ask(address, true)) return false;
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) await showScreensAppearanceInSetup(window);
    const release = window && await holdOfficePicture(window);
    if (event.sender.isDestroyed() || modal || changingServer()) { release?.(); return false; }
    void event.sender.loadURL(ADDRESS_PAGE_URL);
    return true;
  });
  ipcMain.handle(bridgeChannel('thisMacQuestion'), (event) => {
    if (!fromAddressPage(event)) throw new Error(`Only setup can read the question about this ${words.computer}.`);
    return question.open(serverAddress()) !== null;
  });
  ipcMain.handle(bridgeChannel('leaveThisMac'), async (event) => {
    if (!fromAddressPage(event)) throw new Error(`Only setup can answer for this ${words.computer}.`);
    const open = question.open(serverAddress());
    if (thisMacRun) return;
    if (open) question.no(open);
    await openScreensWindow(open?.newHome ? setupStep('model') : lastScreenUrl, true);
  });
  ipcMain.handle(bridgeChannel('joinThisMac'), (event) => {
    if (!fromAddressPage(event)) throw new Error(`Only setup can answer for this ${words.computer}.`);
    if (updateRun.current()) throw new Error(`Finish the update before setting up this ${words.computer}.`);
    const open = question.open(serverAddress());
    if (!open) throw new Error(`Setup does not ask about this ${words.computer} now.`);
    return joinThisMac(open);
  });
  ipcMain.handle(bridgeChannel('checkDeviceRemoved'), async (event) => {
    if (!fromAppOrAddressPage(event)) return false;
    return eraseIfRemoved();
  });
  ipcMain.handle(bridgeChannel('useServerAddress'), async (event, typed: unknown, continueSharing: unknown, askThisMac: unknown) => {
    if (!fromAddressPage(event)) throw new Error('Only the address page can change the server address.');
    if (updateRun.current()) throw new Error('Finish the update before changing servers.');
    if (typeof typed !== 'string') throw new Error('The address must be text.');
    void thisMac.dropEarlyDownload();
    const result = await switchServer(typed, serverChangeHost, continueSharing === true);
    if (result.ok && askThisMac === true && !isLoopbackAddress(result.address) && await question.ask(result.address, false))
      return { ...result, asksThisMac: true };
    if (result.ok) await openScreensWindow(lastScreenUrl, true);
    return result;
  });
  // The app builds the link from the home's own address and takes nothing from the page, so an
  // artifact cannot put a link of its own in the share menu, or open the menu without a click.
  ipcMain.handle(bridgeChannel('shareLink'), async (event) => {
    if (!fromAppOrAddressPage(event)) throw new Error('Only the app can share a link.');
    if (!userJustActed(lastUserAction.get(event.sender) ?? 0, Date.now())) throw new Error('Only a click can share the link.');
    const address = serverAddress();
    const home = address ? await sharedAddress(address) : null;
    if (!home) throw new Error('This home has no address for other devices.');
    const link = `${IPHONE_CONNECT_PAGE}#${new URL(home).host}`;
    const window = BrowserWindow.fromWebContents(event.sender);
    new ShareMenu({ urls: [link] }).popup(window ? { window } : {});
  });
}

function applicationMenu(): Menu {
  const changeServer: MenuItemConstructorOptions = {
    label: 'Change server address…',
    enabled: !modal && !updateRun.current() && !sharingRun && !changingServer(),
    click: () => { sharingPurpose = null; if (!thisMacRun) question.close(); openWindow(ADDRESS_PAGE_URL); },
  };
  const checkForUpdates: MenuItemConstructorOptions = {
    label: 'Check for Updates…',
    visible: shellUpdates !== undefined,
    enabled: !modal && !updateRun.current() && !setupRunning(),
    click: () => { void openUpdatePage(); },
  };
  const retryScreens: MenuItemConstructorOptions = {
    label: 'Try Screens Again',
    enabled: !modal,
    click: () => { void screens.retry(); },
  };
  const netLogSwitch: MenuItemConstructorOptions = {
    label: 'Record Network Log for a Day',
    type: 'checkbox',
    checked: netLogIsOn(),
    click: (item) => {
      const rebuild = () => Menu.setApplicationMenu(applicationMenu());
      void (item.checked ? startNetLogForADay(rebuild) : endNetLog().then(rebuild));
    },
  };
  const template: MenuItemConstructorOptions[] =
    process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              checkForUpdates,
              { type: 'separator' },
              changeServer,
              retryScreens,
              netLogSwitch,
              { type: 'separator' },
              ...captureMenuItems(),
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
          { role: 'fileMenu' },
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
        ]
      : [
          { label: 'File', submenu: [checkForUpdates, changeServer, retryScreens, netLogSwitch, { type: 'separator' }, { role: 'quit' }] },
          { role: 'editMenu' },
          { role: 'viewMenu' },
          { role: 'windowMenu' },
        ];
  const menu = Menu.buildFromTemplate(template);
  if (modal) {
    // The default View menu reloads the BrowserWindow, even when its child owns focus.
    for (const item of menu.items.flatMap(group => group.submenu?.items ?? [])) {
      if (item.role?.toLowerCase().endsWith('reload')) item.enabled = false;
    }
  }
  return menu;
}

/** Pictures that a page made go to Downloads without a dialog each, as in a browser. */
function savePagePicturesToDownloads(): void {
  session.defaultSession.on('will-download', (_event, item) => {
    if (!item.getURL().startsWith('blob:')) return;
    const folder = app.getPath('downloads'), { name, ext } = parse(item.getFilename());
    let path = join(folder, name + ext);
    for (let copy = 1; existsSync(path); copy++) path = join(folder, `${name} (${copy})${ext}`);
    item.setSavePath(path);
  });
}

// A Mac shows this page only after a wait, so it says so at once.
const openingUrl = linux ? OPENING_URL : `${OPENING_URL}?slow`;
const earlyWindow: EarlyWindow = {
  open: () => {
    if (!mainWindow || earlyWindow.waiting()) openWindow(openingUrl);
    followActivation?.();
  },
  waiting: () => mainWindow !== null && ['', openingUrl].includes(mainWindow.webContents.getURL()),
};
/** Lets the Dock and a second start open a closed window. Set until that starts. */
let followActivation: (() => void) | null = null;

/** A start that stops has no other sign, and the opening page can be open. The person tries again or quits. */
async function sayStartFailed(error: unknown): Promise<void> {
  console.error('Desktop start:', error);
  if (mainWindow) openWindow(`${OPENING_URL}?stopped`);
  const options = {
    type: 'error' as const,
    message: 'Regular Staff could not open.',
    detail: error instanceof Error ? error.message : String(error),
    buttons: ['Try Again', 'Quit'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  const { response } = await (mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options));
  if (response === 0) app.relaunch();
  app.exit(0);
}

const started = app.whenReady().then(async () => {
  if (folderProblem) throw folderProblem;
  if (!await prepareApplicationLocation()) return;
  handleAppScheme({ compare: () => compareServer(serverChangeHost), lost: serverLost });
  await moveSavedData();
  savedDataMoved = true;
  answerPermissionRequests();
  savePagePicturesToDownloads();
  powerMonitor.on('resume', () => {
    const resumedAt = Date.now();
    serverLost();
    const contents = mainWindow?.webContents;
    if (contents && isScreensDocument(contents.getURL())) contents.send(RESUME_CHANNEL, resumedAt);
    checkConfirmedUpdate();
  });
  startPowerLog();
  await resumeNetLog(() => Menu.setApplicationMenu(applicationMenu()));
  loadStoredServerAddress();
  selectFailureLog();
  let reopenedUpdated = false;
  if (packagedMac || packagedLinux) {
    updateRun.restore(app.getVersion());
    // The app reopened on the version it installed: it opens on Updated.
    reopenedUpdated = updateRun.result()?.completedAt != null;
    shellUpdates = startShellUpdates(serverAddress, updateRun.current, () => modal !== null, setupRunning, packages,
      () => screensAskForNewerApp(() => mainWindow?.webContents ?? null, () => startingFirstWindow));
  }
  screens = new ScreenController(new ScreenStore(join(app.getPath('userData'), 'screens'), PACKED), {
    address: serverAddress,
    scope: serverScope,
    canActivate: () => !modal && (startingFirstWindow || preparingScreens > 0 || (mainWindow !== null && (isScreensDocument(mainWindow.webContents.getURL()) || new URL(mainWindow.webContents.getURL() || ADDRESS_PAGE_URL).host === SCREEN_RECOVERY_HOST))),
    prepareActivation: () => prepareScreenReplacement(),
    cancelActivation: cancelScreenReplacement,
    request: (path, signal) => {
      const url = new URL(path, SCREENS_URL);
      return forward(new Request(url, { signal }), url);
    },
    requireBridgeVersion: (required) => shellUpdates?.requireBridgeVersion(required) ?? Promise.resolve(required <= DESKTOP_BRIDGE_VERSION),
    present: (value, action) => {
      selectScreenPresentation(value);
      recoveryUrl = value.screenRecovery === 'workspace' ? SCREEN_RECOVERY_URL + '?workspace'
        : value.screenRecovery === 'update' ? SCREEN_RECOVERY_URL : null;
      if (action === 'select' || !mainWindow) return;
      const window = mainWindow;
      const url = window.webContents.getURL();
      const host = new URL(url || ADDRESS_PAGE_URL).host;
      if (![SCREENS_HOST, SCREEN_RECOVERY_HOST].includes(host)) return;
      if (recoveryUrl) {
        openWindow(recoveryUrl);
      } else if (action === 'navigate' || host === SCREEN_RECOVERY_HOST || (screens.reopening && url !== lastScreenUrl())) {
        // Navigate back to the saved route. After an exit Electron starts a new renderer.
        openWindow(lastScreenUrl());
      } else {
        // The route lives in the hash. A same-URL load would not replace the document.
        window.webContents.reload();
      }
    },
  });
  answerBridgeCalls();
  installCapture({
    current: () => modal ? null : mainWindow,
    open: () => { if (mainWindow) focusWindow(app, mainWindow); else void openScreensWindow(lastScreenUrl).then(window => { if (window) focusWindow(app, window); }); },
    menuChanged: () => Menu.setApplicationMenu(applicationMenu()),
  });
  Menu.setApplicationMenu(applicationMenu());
  // Dock activation and a direct second launch share the closed-window route.
  // It starts with the first window. On macOS the start itself is an activation.
  followActivation = () => {
    followActivation = null;
    handleWindowActivation(app, () => mainWindow, () => {
      if (serverSetup.view().phase !== 'idle') openWindow(ADDRESS_PAGE_URL);
      else void openScreensWindow(lastScreenUrl);
    });
  };
  await openFirstWindow(updateRun, openWindow, async () => {
    await compareServer(serverChangeHost);
    const first = await openingPage(reopenedUpdated ? () => withUpdatedMark(lastScreenUrl()) : lastScreenUrl);
    await screens.connect();
    return first;
  }, earlyWindow);
  startingFirstWindow = false;
  void removeSetupLeftovers().then(() => {
    // Without an address, the window shows setup.
    if (serverAddress() === null && neverHadAddress()) return thisMac.startEarlyDownload();
  });
  screenInterval = setInterval(() => {
    if (!modal) void screens.check();
    checkConfirmedUpdate();
  }, SCREEN_CHECK_INTERVAL_MS);
  checkConfirmedUpdate();
  screenInterval.unref();
  onDeviceRemoved(() => void eraseIfRemoved());
  holdNotificationStream(openRoute);
  followActivation?.();
  if (packagedMac) {
    if (mainWindow) void askForNotificationsAgain(mainWindow);
    // The installer of macOS can still hold its cache when it opens the app.
    setTimeout(() => void removeEarlierApp().catch(error => console.warn('Could not remove the earlier app', error)), 60_000).unref();
  }
});
started.catch(sayStartFailed);

app.on('window-all-closed', () => {
  // The move of the saved data closes its own windows before the first one opens.
  if (process.platform !== 'darwin' && savedDataMoved) app.quit();
});

let setupStopped = false;
app.on('before-quit', (event) => {
  // The installer removes what it made before it exits. If it hangs, quit anyway: it can finish
  // alone, and its mark tells the next setup what is left.
  if (thisMac.busy && !setupStopped) {
    event.preventDefault();
    void Promise.race([thisMac.stop(), delay(SETUP_STOP_LIMIT_MS)]).finally(() => {
      setupStopped = true;
      app.quit();
    });
    return;
  }
  if (shellUpdates?.interceptQuit()) {
    event.preventDefault();
    return;
  }
  confirmedSave.quit();
  startWorkspace(false);
  updateRun.stop();
  if (screenInterval) clearInterval(screenInterval);
  screens?.stop();
  shellUpdates?.stop();
});

// Not in before-quit: another part can still stop the quit there.
app.on('will-quit', () => thisMac.leaveEarlyDownload());
