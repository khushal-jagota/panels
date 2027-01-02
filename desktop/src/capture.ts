import { app, BrowserWindow, desktopCapturer, ipcMain, screen, shell, systemPreferences } from 'electron';
import { createInterface } from 'node:readline';
import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { bridgeChannel, type CaptureAnswer, type CaptureNotice, type CaptureRequest, type CaptureSend, type CaptureWorker } from './bridge';
import { previewBounds } from './capture_bounds';
import { APP_ID, besideWindow, macOSAsked, permissionGuide, type PermissionAnswer, type PermissionSight } from './capture_guide';
import { captureKeys, isCaptureKeys, type CaptureShortcut } from './capture_keys';
import { answerOverlays, centeredOn, openOverlay, overlayOf, topOf, type Overlay } from './capture_windows';
import { isScreensDocument } from './screens/observer';
import { readJson, writeJson } from './stored_json';
import { serverScope } from './server_address';
import { screenRecordingReason } from './permissions_before_move';
import { holdFirstShow } from './window_activation';

const PERMISSION_PAGE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
const PERMISSION = 'capture-permission.json';
const HOME_MS = 20_000;
const LOOK_MS = 400;
/** The question of macOS comes a moment after the picture. */
const QUESTION_MS = 1_200;
/** How long to look for that question after a refused picture, and after the panel opened. */
const LATE_QUESTION_MS = 3_000;
const PILL_MS = 4_000;
/** How long the focus takes to move after a window closes. */
const FOCUS_MS = 500;

type Target = Electron.Rectangle & { id: number; pid: number };
type Permission = PermissionAnswer & {
  /** The window that waits for the permission. */
  target?: Target;
};
type Session = {
  panel: Overlay; home: BrowserWindow; scope: ReturnType<typeof serverScope>; workers: CaptureWorker[]; sending: boolean;
};
class WindowGone extends Error {}

const helperPath = join(process.resourcesPath, '..', 'Helpers', 'front-window');
async function helper<T>(...words: string[]): Promise<T> {
  const { stdout } = await promisify(execFile)(helperPath, words, { timeout: 5000 });
  return JSON.parse(stdout) as T;
}
const frontWindow = () => helper<Target>();
const sight = () => helper<PermissionSight>('permission');
const raise = (target: Target) => helper<Target>('raise', String(target.pid), String(target.id)).catch(() => { throw new WindowGone(); });
const appAllowed = () => systemPreferences.getMediaAccessStatus('screen') === 'granted';

let shortcut: CaptureShortcut | undefined;
let pointHere = () => {};
let changeKeys = () => {};

export function captureMenuItems(): Electron.MenuItemConstructorOptions[] {
  if (!shortcut) return [];
  const keys = shortcut;
  return [
    { label: 'Point at Something', accelerator: keys.accelerator(), click: () => pointHere() },
    { label: `Use ${keys.text()} in Other Apps`, type: 'checkbox', checked: keys.on(), click: item => {
      void keys.turn(item.checked).then(() => { if (keys.view().taken) changeKeys(); });
    } },
    { label: 'Change Keys…', click: () => changeKeys() },
  ];
}

export function installCapture({ current, open, menuChanged }: {
  current: () => BrowserWindow | null;
  /** Brings the app to the front, with a window. */
  open: () => void;
  menuChanged: () => void;
}): void {
  let session: Session | undefined;
  let notice: Overlay | undefined;
  let busy = false;
  let quitting = false;
  /** The question of macOS that waits for an answer. */
  let question: Target | undefined;
  app.on('before-quit', () => { quitting = true; });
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
    if (!home?.isFocused() || !trusted(event, home)) throw new Error('Open Regular Staff first.');
    const area = previewBounds(box, event.sender.getZoomFactor(), home.getContentBounds());
    const picture = await event.sender.capturePage(area);
    if (picture.isEmpty() || screens() !== home) throw new Error('The page closed.');
    return picture.toDataURL();
  });
  ipcMain.handle('regular-staff:page-picture', async (event, box: Electron.Rectangle) => {
    const home = screens();
    if (!home || !trusted(event, home)) throw new Error('Open Regular Staff first.');
    const picture = await event.sender.capturePage(previewBounds(box, event.sender.getZoomFactor(), home.getContentBounds()));
    if (picture.isEmpty()) throw new Error('The page closed.');
    // A PNG of a whole page takes longer than the slide can wait.
    return `data:image/jpeg;base64,${picture.toJPEG(90).toString('base64')}`;
  });

  if (process.platform !== 'darwin') return;
  answerOverlays();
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
  /** Null: the home does not answer, or the app has no home yet. */
  async function staff(home: BrowserWindow): Promise<CaptureWorker[] | null> {
    const people = await ask(home, { kind: 'workers' });
    return Array.isArray(people) && people.length ? people : null;
  }

  // The small windows. One at a time.
  async function show(view: CaptureNotice, place: Overlay['place'], answered?: (yes: boolean) => void, parent?: BrowserWindow) {
    notice?.close();
    const opened: Overlay = await openOverlay(view, place, { parent, answered, closed: () => {
      if (notice === opened) notice = undefined;
    } });
    notice = opened;
    return opened;
  }
  function sheet(view: Omit<CaptureNotice & { kind: 'sheet' }, 'kind'>, target: Target): Promise<boolean> {
    return new Promise((resolve, reject) => {
      let opened: Overlay | undefined;
      show({ kind: 'sheet', ...view }, centeredOn(target), yes => { resolve(yes); opened?.close(); }).then(overlay => { opened = overlay; }, reject);
    });
  }
  async function noPicture(target: Target) {
    const pill = await show({ kind: 'pill', text: 'No picture was taken' }, topOf(target));
    setTimeout(() => pill.close(), PILL_MS);
  }
  async function notConnected(target: Target) {
    if (await sheet({ title: 'Regular Staff is not connected', text: `Connect it once. Then press ${shortcut!.text()} here again.`,
      yes: 'Open Regular Staff', no: 'Not now' }, target)) open();
  }
  const windowGone = (target: Target) => sheet({ title: 'You can show your screen now',
    text: `Your window is closed. Go to any window and press ${shortcut!.text()}.`, yes: 'OK' }, target);

  /** The guide stands beside the windows of macOS and follows them. */
  function guide(target: Target, stopped: () => void) {
    let beside: Electron.Rectangle | undefined;
    let shown: Overlay | undefined;
    let following: ReturnType<typeof follow> | undefined;
    function follow(id: number, pid: number) {
      const child = spawn(helperPath, ['follow', String(pid), String(id)]);
      const lines = createInterface({ input: child.stdout });
      // If tracking ends, the ordinary permission checks still position the guide.
      const stop = () => {
        if (following?.stop !== stop) return;
        following = undefined;
        lines.close();
        child.stdin.end();
      };
      child.on('error', stop);
      child.once('close', stop);
      lines.on('line', line => {
        if (following?.stop !== stop) return;
        try {
          beside = JSON.parse(line) as Target;
          shown?.move();
        } catch { stop(); }
      });
      return { id, pid, stop };
    }
    return {
      async say(view: CaptureNotice, next?: Electron.Rectangle & { id?: number; pid?: number }) {
        if (!following || following.id !== next?.id || following.pid !== next.pid) {
          following?.stop();
          beside = next;
          if (next?.id && next.pid) following = follow(next.id, next.pid);
        }
        if (shown && !shown.window.isDestroyed()) {
          shown.change(view);
          shown.move();
          return;
        }
        shown = await show(view, size => besideWindow(size, screen.getDisplayMatching(beside ?? target).workArea, beside),
          yes => { if (yes) { app.relaunch(); app.quit(); } else { stopped(); this.quiet(); } });
      },
      quiet() {
        following?.stop();
        const old = shown;
        shown = undefined;
        if (old) old.answered = undefined;
        old?.close();
      },
    };
  }

  /** Our sheet, and then the guide until macOS allows it. False: the person stopped. If the app must open
   *  again, this ends with the app, and the next start takes the picture. */
  async function permit(target: Target): Promise<boolean> {
    const known = readJson<Permission>(PERMISSION);
    // The switch is on, and only the app must open again. Then the guide alone says so.
    const on = (await sight()).allowed;
    const first = !macOSAsked(known) && !on;
    const reason = first && screenRecordingReason() || 'macOS must allow it first.';
    const go = on || await sheet(first
      ? { title: 'Show this window to your staff', text: `${reason} We show you each step and bring you back here.`, yes: 'Continue', no: 'Not now', window: true }
      : { title: 'Screen Recording is off', text: 'Turn on Regular Staff in System Settings. We bring you back here.', yes: 'Open System Settings', no: 'Not now', window: true }, target);
    if (!go) return false;
    writeJson(PERMISSION, { asked: APP_ID, target } satisfies Permission);
    // This one call makes macOS ask, and puts the app in the list. There is no other call without the permission.
    if (first) void desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {});
    else if (!on) void shell.openExternal(PERMISSION_PAGE);
    let stopped = false;
    const words = guide(target, () => { stopped = true; });
    const look = permissionGuide(first ? 'question' : 'settings', Date.now());
    try {
      while (!stopped) {
        const seen = await sight().catch(() => null);
        if (stopped) break;
        // The question opens inactive, and then its buttons ignore the first click.
        if (seen?.question && seen.question.id !== question?.id) void raise(seen.question).catch(() => {});
        question = seen?.question;
        const next = seen ? look(seen, appAllowed(), Date.now()) : { do: 'wait' as const };
        if (next.do === 'allowed') return true;
        if (next.do === 'show') await words.say(next.notice, next.beside);
        else words.quiet();
        if (next.do === 'openSettings') void shell.openExternal(PERMISSION_PAGE);
        if (next.do === 'denied') { await noPicture(target); break; }
        await delay(LOOK_MS);
      }
      return false;
    } finally {
      words.quiet();
      question = undefined;
      // A quit closes the guide too, and the next start needs the window that waits.
      if (!quitting) writeJson(PERMISSION, { asked: APP_ID } satisfies Permission);
    }
  }

  /** The picture of this one window, and of nothing else. */
  async function pixels(target: Target): Promise<string> {
    const display = screen.getDisplayMatching(target);
    const ratio = Math.min(display.scaleFactor, 4096 / Math.max(target.width, target.height));
    const sources = await desktopCapturer.getSources({
      types: ['window'], thumbnailSize: { width: Math.ceil(target.width * ratio), height: Math.ceil(target.height * ratio) },
    });
    const image = sources.find(item => item.id.split(':')[1] === String(target.id))?.thumbnail;
    // Never substitute the screen, a window of the same name or a new front window.
    if (!image || image.isEmpty()) throw new Error('No matching window.');
    return image.toDataURL();
  }
  /** macOS can put its question in front of a picture, and it can still give the picture. Then the answer counts.
   *  `first`: the first picture after the permission, so the question is likely. */
  async function windowPicture(target: Target, first: boolean): Promise<string> {
    let png: string | undefined, problem: unknown, ended: number | undefined;
    void pixels(target).then(result => { png = result; }, error => { problem = error; }).finally(() => { ended = Date.now(); });
    const words = guide(target, () => {});
    try {
      for (let asked = false; ;) {
        await delay(50);
        // One look after the picture. Before it, the question can hold it back.
        const settled = ended;
        const seen = await sight();
        if (seen.allowQuestion) {
          asked = true;
          await words.say({ kind: 'guide', title: 'Choose Allow', text: 'Then your picture is ready.' }, seen.allowQuestion);
        } else if (asked) {
          await words.say({ kind: 'guide', title: 'Preparing your picture', text: 'Your window will stand still in a moment.' });
          if (seen.settingsInFront || !seen.allowed) throw new Error('Not allowed.');
          const again = await raise(target);
          return await pixels(again);
        } else if (settled) {
          const good = !problem && (await frontWindow().catch(() => undefined))?.id === target.id;
          const waited = Date.now() - settled;
          if (good && (!first || waited > QUESTION_MS)) return png!;
          // macOS can refuse the picture first and ask a moment later.
          if (!good && waited > LATE_QUESTION_MS) throw problem ?? new Error('The front window changed.');
        }
        if (seen.allowQuestion || first || settled) await delay(LOOK_MS);
      }
    } finally { words.quiet(); }
  }

  /** Months later macOS asks again, and its question can come after the picture. */
  async function answerLateQuestion(target: Target, panel: Overlay) {
    const words = guide(target, () => {});
    const until = Date.now() + LATE_QUESTION_MS;
    try {
      for (let asked = false; session?.panel === panel;) {
        const seen = await sight();
        if (seen.allowQuestion) {
          asked = true;
          await words.say({ kind: 'guide', title: 'Choose Allow', text: 'Then your picture is ready.' }, seen.allowQuestion);
        } else if (asked) {
          words.quiet();
          if (seen.allowed && !seen.settingsInFront) panel.window.focus();
          else {
            panel.close();
            await noPicture(target);
          }
          return;
        } else if (Date.now() > until) return;
        await delay(LOOK_MS);
      }
    } finally { words.quiet(); }
  }

  async function showPicture(home: BrowserWindow, scope: Session['scope'], target: Target, workers: CaptureWorker[], shown?: () => void) {
    const png = await windowPicture(target, !!shown);
    if (screens() !== home || serverScope() !== scope || !shown && home.isFocused()) return;
    const area = screen.getDisplayMatching(target).workArea;
    const panel = await openOverlay({ kind: 'picture', png, workers, from: { x: target.x - area.x, y: target.y - area.y, w: target.width, h: target.height } }, () => area, {
      shown,
      closed: () => {
        home.removeListener('closed', close);
        contents.removeListener('did-start-navigation', changed);
        session = undefined;
        // macOS can give the focus of the panel to the window of the app. The person was in the other app.
        const back = () => { void raise(target).catch(() => {}); };
        if (home.isDestroyed()) return;
        if (home.isFocused()) return back();
        home.once('focus', back);
        setTimeout(() => { if (!home.isDestroyed()) home.removeListener('focus', back); }, FOCUS_MS);
      },
    });
    // Return focus while the picture still covers the main window. Otherwise macOS
    // can activate that window between the close and the helper's first response.
    let returning = false;
    panel.window.on('close', event => {
      if (quitting || !panel.window.isFocused()) return;
      event.preventDefault();
      if (returning) return;
      returning = true;
      void raise(target).catch(() => {}).finally(() => panel.close());
    });
    const close = () => panel.close();
    const contents = home.webContents;
    function changed(details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) {
      if (details.isMainFrame && !details.isSameDocument) close();
    }
    contents.on('did-start-navigation', changed);
    home.once('closed', close);
    session = { panel, home, scope, workers, sending: false };
    void answerLateQuestion(target, panel).catch(() => {});
  }

  const closePanel = () => session?.panel.close();
  function active(event: Electron.IpcMainInvokeEvent) {
    if (!session || overlayOf(event) !== session.panel || session.home !== screens() || session.scope !== serverScope()) throw new Error('Capture expired.');
    return session;
  }
  ipcMain.handle('regular-staff:capture-send', async (event, send: CaptureSend) => {
    const view = active(event);
    const worker = view.workers.find(item => item.id === send.worker.id && item.conversation === send.worker.conversation);
    if (view.sending || !worker || !send.png.startsWith('data:image/png;base64,')) throw new Error('Invalid capture.');
    view.sending = true;
    const answer = await ask(view.home, { kind: 'send', send: { ...send, worker } });
    if (answer && !Array.isArray(answer) && answer.status === 'error') view.sending = false;
    return answer ?? { status: 'check' };
  });

  /** The keys, in any app. */
  async function press() {
    const home = screens();
    if (session) { session.panel.window.focus(); return; }
    if (home?.isFocused()) { void ask(home, { kind: 'point' }); return; }
    if (busy) {
      if (notice?.view.kind === 'sheet') notice.window.focus();
      else if (question) void raise(question).catch(() => {});
      return;
    }
    busy = true;
    const scope = serverScope();
    let target: Target | undefined;
    try {
      target = await frontWindow();
      const people = home && await staff(home);
      if (!home || !people) { await notConnected(target); return; }
      // Without the permission no capture call goes out, because macOS can answer each one with its question.
      if (!appAllowed() || !(await sight()).allowed) {
        if (!await permit(target)) return;
        target = await raise(target);
      }
      await showPicture(home, scope, target, people);
    } catch (error) {
      closePanel();
      if (target) await (error instanceof WindowGone ? windowGone(target) : noPicture(target));
    } finally { busy = false; }
  }

  /** The app opened again with the permission: back to the window, and its picture without a second press. */
  async function comeBack(target: Target) {
    busy = true;
    const release = holdFirstShow();
    const until = Date.now() + HOME_MS;
    let pill: Overlay | undefined;
    try {
      pill = await show({ kind: 'pill', text: 'Taking your picture', busy: true }, topOf(target));
      const front = await raise(target);
      let home: BrowserWindow | null = null, people: CaptureWorker[] | null = null;
      while (!people && Date.now() < until) {
        home = screens();
        people = home && await staff(home);
        if (!people) await delay(LOOK_MS);
      }
      if (!home || !people) { pill.close(); release(); await notConnected(target); return; }
      // The window of the app opens behind the panel, and stays behind the earlier window when the panel closes.
      await showPicture(home, serverScope(), front, people, () => {
        pill?.close();
        release();
        void raise(front).catch(() => {}).finally(() => { if (session) session.panel.window.focus(); });
      });
    } catch (error) {
      closePanel();
      release();
      await (error instanceof WindowGone ? windowGone(target) : noPicture(target));
    } finally {
      if (!session) { pill?.close(); release(); }
      busy = false;
    }
  }

  const keys = shortcut = captureKeys(() => { void press(); }, () => {
    menuChanged();
    const home = screens();
    home?.webContents.send('regular-staff:capture-keys', keys.view());
  }, async (letter, modifiers) => (await helper<{ free: boolean }>('keys', letter, String(modifiers))).free);
  ipcMain.handle('regular-staff:capture-keys-now', event => {
    const home = current();
    if (!home || !trusted(event, home)) throw new Error('Open Regular Staff first.');
    return keys.view();
  });
  app.on('browser-window-focus', () => keys.retry());
  app.once('will-quit', () => keys.end());

  pointHere = () => {
    const home = screens();
    if (!home) { open(); return; }
    if (!home.isFocused()) home.focus();
    void ask(home, { kind: 'point' });
  };
  changeKeys = () => {
    const home = current();
    const over = home?.isVisible() && !home.isMinimized() ? home : undefined;
    keys.pause();
    const area = screen.getPrimaryDisplay().workArea;
    void show({ kind: 'keys', over: !!over }, size => over && !over.isDestroyed() ? over.getContentBounds() : centeredOn({ ...area })(size), () => {
      keys.resume();
      if (notice?.view.kind === 'keys') notice.close();
    }, over);
  };
  ipcMain.handle(bridgeChannel('changeCaptureKeys'), event => {
    const home = screens();
    if (home && trusted(event, home)) changeKeys();
  });
  ipcMain.handle('regular-staff:capture-keys-free', (event, next: unknown) => overlayOf(event).view.kind === 'keys' && isCaptureKeys(next) && keys.free(next));
  ipcMain.handle('regular-staff:capture-keys-use', (event, next: unknown) => {
    const overlay = overlayOf(event);
    if (overlay.view.kind !== 'keys' || !isCaptureKeys(next)) throw new Error('Press the keys first.');
    keys.use(next);
    overlay.close();
  });

  const known = readJson<Permission>(PERMISSION);
  if (known?.target) {
    writeJson(PERMISSION, { asked: known.asked } satisfies Permission);
    if (appAllowed()) void comeBack(known.target);
  }
}
