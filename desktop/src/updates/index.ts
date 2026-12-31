import { words } from '../this_computer/platform';
import { reporter } from '../failures/report';
import { UpdateFault, reportCheck } from './failures';
import { app, autoUpdater, BrowserWindow, dialog } from 'electron';
import { rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { DESKTOP_BRIDGE_VERSION } from '../bridge_version';
import { fetchDesktopCompatibility } from '../server_meta';
import { BLOCKED_RETRY_MS, CHECK_INTERVAL_MS, NO_WINDOW_DELAY_MS, QUIT_CHECK_LIMIT_MS, WAITING_CHECK_INTERVAL_MS } from './configuration';
import type { ShellUpdates, VerifiedDesktopUpdate } from './contracts';
import { windowlessInstall } from './lifecycle';
import { removeOldDownloads } from './old_downloads';
import { DesktopReleaseSource, prepareNativeInstall, type PackageUpdater } from './package';

export const SETUP_RUNNING = 'Setup is still running. Try the update again when it ends.';

const macPackage: PackageUpdater = {
  source: () => new DesktopReleaseSource(),
  install: prepareNativeInstall,
  restart: () => autoUpdater.quitAndInstall(),
};

export function startShellUpdates(
  serverAddress: () => string | null,
  runActive: () => boolean,
  confirmationOpen: () => boolean,
  setupRunning: () => boolean,
  packages: PackageUpdater = macPackage,
  /** The screens ask for a newer app themselves. */
  screensAsk: () => Promise<boolean> = async () => false,
): ShellUpdates {
  const source = packages.source();
  let verified: VerifiedDesktopUpdate | null = null;
  let offered = false;
  let issue: Error | null = null;
  let checking: Promise<void> | undefined;
  let installing = false;
  /** The version the installer already prepared for the next start. */
  let staged: string | null = null;
  let quittingForInstall = false;
  let quitRequested = false;
  let quitWithoutInstall = false;
  let handingOver = false;
  let quitLimit: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let lastCheckStarted = -Infinity;
  let floor = 0;
  let remindAt = 0;
  let dialogOpen = false;
  let askingScreens = false;
  const logError = (error: unknown): void => console.warn('Desktop update:', error);
  // The first check waits, so its own download folder is never an old one.
  const oldDownloadsRemoved = removeOldDownloads(app.getPath('userData')).catch(logError);

  const lifecycle = windowlessInstall({
    now: Date.now,
    schedule: (callback, delay) => { const timer = setTimeout(callback, delay); timer.unref(); return timer; },
    cancel: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
  }, () => BrowserWindow.getAllWindows().length, () => {
    if (ready() && !packages.needs) void install(false, false).catch(logError);
  }, NO_WINDOW_DELAY_MS);

  // An open check blocks background installs before we know if an update is available.
  function busy(): boolean { return confirmationOpen() || runActive() || setupRunning(); }

  function ready(): boolean {
    return !stopped && !quittingForInstall && !installing && !checking && !busy() && !dialogOpen && offered && !!verified && !issue;
  }

  function check(): Promise<void> {
    if (checking) return checking;
    lastCheckStarted = Date.now();
    lifecycle.downloadPending();
    const report = reporter();
    checking = (async () => {
      try {
        await oldDownloadsRemoved;
        const release = await source.latest();
        if (stopped) return;
        offered = release !== null;
        if (release && (release.version !== verified?.version || (release.listedSha512 && release.listedSha512 !== verified.sha512))) {
          const next = await source.prepare();
          const previous = verified;
          if (!stopped) {
            verified = next;
            console.info(`Desktop update: verified ${next.version}`);
          }
          const obsolete = stopped ? next : previous;
          if (obsolete) void rm(obsolete.folder, { recursive: true, force: true }).catch(logError);
        }
        issue = null;
      } catch (error) {
        logError(error);
        if (!stopped) reportCheck(error, report);
        issue = new Error(`Regular Staff could not download or verify the ${words.computer} update.`, { cause: error });
      }
    })().finally(() => {
      checking = undefined;
      // Set the timer only after a successful check. A failed C never installs the retained B.
      if (ready()) lifecycle.downloaded();
      void offerCompatibility().catch(logError);
    });
    return checking;
  }

  async function latestVerified(requiredBridge = 0): Promise<VerifiedDesktopUpdate | null> {
    if (checking) await checking;
    await check();
    if (issue) throw issue;
    const candidate = verified;
    if (!offered || !candidate) return null;
    if (candidate.bridgeVersion < Math.max(floor, requiredBridge))
      throw new Error(`The available ${words.computer} update does not support this server yet.`);
    return candidate;
  }

  function closeWithoutInstall(): void {
    clearTimeout(quitLimit);
    if (quitWithoutInstall) return;
    quitWithoutInstall = true;
    app.quit();
  }

  async function install(relaunch: boolean, confirmedRun: boolean, requiredBridge?: number, beforeInstall?: (version: string) => void, requireMachineResume = false): Promise<boolean> {
    // A restart would stop setup or sharing part way, also for an update that the person confirmed.
    if (setupRunning()) {
      if (confirmedRun) throw new Error(SETUP_RUNNING);
      return false;
    }
    if (stopped || quittingForInstall || (busy() && !confirmedRun)) return false;
    if (installing) throw new Error(`The ${words.updateApp} is already ready to restart.`);
    installing = true;
    let waitForNoWindow = false;
    // A background install never closes a window. A quit and a restart that the person chose do.
    const windowOpened = (): boolean => {
      waitForNoWindow = !relaunch && !quitRequested && BrowserWindow.getAllWindows().length > 0;
      return waitForNoWindow;
    };
    lifecycle.downloadPending();
    try {
      const candidate = await latestVerified(requiredBridge);
      if (!candidate || stopped || quitWithoutInstall || (confirmedRun && !runActive())) return false;
      if (requireMachineResume && !candidate.resumesMachines) return false;
      if (setupRunning()) throw new Error(SETUP_RUNNING);
      if (windowOpened()) return false;
      beforeInstall?.(candidate.version);
      console.info(`Desktop update: native install requested for ${candidate.version}`);
      const report = reporter();
      // The quit limit ends here. The installer now checks the local download without the network.
      clearTimeout(quitLimit);
      handingOver = true;
      try {
        // Reuse the prepared version if a window interrupted the previous handoff.
        if (staged !== candidate.version) {
          staged = null;
          await packages.install(candidate);
          staged = candidate.version;
          console.info(`Desktop update: ${words.account} staged ${candidate.version}`);
        }
        if (windowOpened()) return false;
        quittingForInstall = true;
        if (relaunch) packages.restart();
        else app.quit();
        return true;
      } catch (error) {
        report(error instanceof UpdateFault ? error.failure : 'install');
        throw error;
      }
    } finally {
      installing = false;
      handingOver = false;
      if (quitRequested && !quittingForInstall) closeWithoutInstall();
      else if (waitForNoWindow) lifecycle.downloaded();
    }
  }

  async function offerCompatibility(): Promise<void> {
    if (askingScreens || floor <= DESKTOP_BRIDGE_VERSION) return;
    askingScreens = true;
    // The answer can take as long as the first page, so all checks come after it.
    try { if (await screensAsk()) return; }
    finally { askingScreens = false; }
    const address = serverAddress();
    if (stopped || installing || busy() || dialogOpen || checking || floor <= DESKTOP_BRIDGE_VERSION || Date.now() < remindAt) return;
    const canRestart = ready() && verified!.bridgeVersion >= floor;
    dialogOpen = true;
    let tryAgain = false;
    try {
      const result = await dialog.showMessageBox({
        type: canRestart ? 'info' : 'warning',
        title: canRestart ? 'Restart Regular Staff' : 'Update Regular Staff',
        message: canRestart ? 'Regular Staff needs to restart for its new screens.' : issue?.message ?? `No ${words.computer} update for this server is ready yet.`,
        detail: [canRestart && packages.needs, 'Work continues.'].filter(Boolean).join(' '),
        buttons: [canRestart ? 'Restart Regular Staff' : 'Try Again', 'Later'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (stopped || address !== serverAddress() || floor <= DESKTOP_BRIDGE_VERSION || result.response !== 0) return;
      if (canRestart) await install(true, false);
      else tryAgain = true;
    } finally {
      dialogOpen = false;
      remindAt = tryAgain ? 0 : Date.now() + BLOCKED_RETRY_MS;
      if (tryAgain) void check();
      else if (ready()) lifecycle.downloaded();
    }
  }

  async function installForHome(): Promise<string | null> {
    if (setupRunning()) return SETUP_RUNNING;
    try {
      if (await install(true, false)) return null;
    } catch (error) {
      logError(error);
      if (issue || !verified || verified.bridgeVersion >= floor)
        return issue?.message ?? `Regular Staff could not install the ${words.computer} update.`;
    }
    return 'No newer app is ready yet.';
  }

  async function requireBridgeVersion(required: number): Promise<boolean> {
    if (!Number.isSafeInteger(required) || required < 0) throw new Error('Invalid required desktop bridge version');
    floor = required;
    if (required <= DESKTOP_BRIDGE_VERSION) return true;
    if (!installing && Date.now() - lastCheckStarted >= BLOCKED_RETRY_MS) void check();
    void offerCompatibility().catch(logError);
    return false;
  }

  async function checkCompatibility(): Promise<void> {
    const address = serverAddress();
    if (!address || stopped) return;
    try {
      const compatibility = await fetchDesktopCompatibility(address);
      if (!stopped && address === serverAddress()) await requireBridgeVersion(compatibility.minimum_bridge_version);
    } catch (error) { logError(error); }
  }

  const interval = setInterval(() => {
    const refreshAfter = offered || issue || floor > DESKTOP_BRIDGE_VERSION ? WAITING_CHECK_INTERVAL_MS : CHECK_INTERVAL_MS;
    if (!installing && Date.now() - lastCheckStarted >= refreshAfter) void check();
    void checkCompatibility();
  }, WAITING_CHECK_INTERVAL_MS);
  interval.unref();
  void check();
  void checkCompatibility();
  lifecycle.windowChanged();

  return {
    windowChanged: lifecycle.windowChanged,
    requireBridgeVersion,
    available: () => !stopped && (!installing || runActive()) && (offered || runActive()),
    // The offer reads metadata only. It must not wait for a background ZIP or
    // replace the provider state used by its download.
    checkForOffer: async signal => {
      const report = reporter();
      try { return (await packages.source().latest(signal)) !== null; }
      catch (error) {
        if (!stopped) reportCheck(error, report);
        logError(error);
        throw error;
      }
    },
    installForUpdate: (requiredBridge, beforeInstall, requireMachineResume) => install(true, true, requiredBridge, beforeInstall, requireMachineResume),
    installForHome,
    interceptQuit: () => {
      if (quittingForInstall || quitWithoutInstall) return false;
      if (!installing && (packages.needs || !ready())) return false;
      if (!quitRequested && !handingOver) quitLimit = setTimeout(closeWithoutInstall, QUIT_CHECK_LIMIT_MS);
      quitRequested = true;
      if (installing) return true;
      void install(false, false).catch(logError);
      return true;
    },
    serverChanged: () => {
      floor = 0;
      remindAt = 0;
      void checkCompatibility();
    },
    stop: () => {
      stopped = true;
      lifecycle.stop();
      clearInterval(interval);
      if (verified) {
        try { rmSync(verified.folder, { recursive: true, force: true }); }
        catch (error) { logError(error); }
      }
    },
  };
}
