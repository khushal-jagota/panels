import type { ServerSetupStep } from './server_setup_lines';
import type { ServerSetupResult, ShownServerKey } from './server_setup_results';
import type { HomeInstallStep } from './this_computer/install_steps';
import type { DesktopUpdateResult, DesktopUpdateView } from './updates/contracts';

/**
 * The bridge: every call a page in the app can make to the native side.
 *
 * This file is the one definition. The preload script exposes it as `window.regularStaff`, and
 * the native side answers each call. A later change adds its call here.
 *
 * Artifact HTML runs at the app's own origin and can reach this object through `parent`.
 * Calls that act answer only shell-owned origins.
 * An artifact can call parent.regularStaff as the top app frame. Only the address read is
 * available there. Server changes answer `regularstaff://setup` alone. Screen retry answers
 * `regularstaff://recovery` alone.
 */

/** `report` is the file that says why the move did not end. */
export type HomeMoveState = { readonly state: 'moves' } | { readonly state: 'stopped'; readonly report: string };

/** The home at `home` on this Mac still has the address `from`, but Tailscale gives this Mac `to`. */
export interface HomeRename {
  home: string;
  from: string;
  to: string;
}

/**
 * `canContinueSharing`: a home on this Mac whose sharing through Tailscale did not finish.
 * `asksThisMac`: setup asks if agents work on this Mac too, before the app opens the home.
 * `movedTo`: the server left this address, and it answers at this one.
 * `rename`: it must take this Mac's new name first. Setup asks the person.
 */
export type ServerAddressResult =
  | { ok: true; address: string; asksThisMac?: true }
  | { ok: false; problem: string; canContinueSharing?: true; movedTo?: string; rename?: HomeRename };

/** A Regular Staff home on this Mac's Tailscale account: its Tailscale device name and HTTPS address. */
export interface TailscaleHome {
  name: string;
  address: string;
}

/** What setup found on Tailscale. `unavailable`: this Mac could not read its Tailscale devices. */
export type TailscaleHomeSearch =
  | { kind: 'unavailable' }
  | { kind: 'searched'; account: string; homes: TailscaleHome[] };

/**
 * How sharing this Mac's home over Tailscale ended. `https-off`: the Tailscale account has no
 * HTTPS certificates or MagicDNS yet, which `settings` turns on. A problem with `changed` came
 * after the home took its new settings: the app can no longer go back to it at its loopback
 * address, and a new run continues where this one stopped. `ask`: a stopped run never changed
 * the home, so the person decides again. `moved`: the server left this Mac, for `address`.
 * `renamed`: this Mac has a new name in Tailscale, which the home takes only after a yes.
 */
export type HomeSharingResult =
  | { kind: 'shared'; address: string }
  | { kind: 'ask' }
  | { kind: 'moved'; address: string }
  | { kind: 'renamed'; rename: HomeRename; changed: true }
  | { kind: 'https-off'; settings: string; changed?: true }
  | { kind: 'problem'; problem: string; changed?: true };

/** What the person was adding when the workspace sent them to share the home, or the Mac's new name. */
export type HomeSharingPurpose = 'iphone' | 'computer' | 'rename';

/**
 * Why setup opened for sharing. `resuming`: an earlier run already changed the home, so setup
 * continues it at once. Otherwise setup waits for the person to start it on the setup page.
 * `rename`: setup asks about this Mac's new name first.
 */
export type HomeSharingStart = { purpose: HomeSharingPurpose; resuming: boolean; rename?: HomeRename };

/**
 * Setting up Regular Staff on this Mac, as the native side reports it.
 * `found` means a server already answers on this Mac, at `address`: connect to it instead. With
 * `moved`, that server left this Mac and answers at `address`.
 * `done` means the new home answers at `address`, and the app has opened it.
 */
export interface ThisMacSetupView {
  phase: 'idle' | 'running' | 'found' | 'done' | 'failed';
  step: 'download' | 'unpack' | 'install' | null;
  /** Bytes downloaded so far, and the size of the download once it is known. */
  downloaded: number;
  size: number | null;
  /** The step that the installer of a home is at. */
  detail: HomeInstallStep | null;
  problem: string | null;
  address: string | null;
  /** The sentence that the person's own panels command stays, or null when there is none. */
  kept_command_note: string | null;
  moved?: true;
  homeOff?: true;
  /** No data arrives, and the download goes on when the line is back. */
  no_connection?: true;
  /** This macOS is too old for a home or for agents. The app can still use a home elsewhere. */
  mac_too_old?: true;
}

/** What the person gives for a server setup. An empty password means the Mac's own SSH key. */
export interface ServerSetupStart {
  address: string;
  password: string;
  /** The `key` of a `changed-key` result, after the person said that they reinstalled the server. */
  acceptedKey?: ShownServerKey;
}

/** Setting up Regular Staff on a server, as the native side reports it. It never holds the password. */
export interface ServerSetupView {
  phase: 'idle' | 'running' | 'canceling' | 'ended';
  address: string;
  step: ServerSetupStep | null;
  /** The page of Tailscale that the server waits for. The app opened it in the browser. */
  page: 'sign-in' | 'https' | null;
  /** The server asked for a page of Tailscale in this run. */
  joinsTailscale: boolean;
  /** With `ended`, which stays until the page puts it away. */
  result: ServerSetupResult | null;
}

/** The homes that came after setup showed its command. `certain`: one, and it is the new one. */
export interface NewServerSearch {
  homes: TailscaleHome[];
  certain: boolean;
}

/** The desktop wire shape of server/client_versions/contracts.ts. */
export interface DesktopClientIdentity {
  kind: 'desktop';
  device_id: string;
  name: string;
  version: string;
  bridge_version: number;
  failure_records_version: 1;
  closed_pages?: 1;
  /** The home writes addresses of the app with this scheme. */
  address_scheme: 'regularstaff';
}

/** What the page needs to open its own WebSocket: the server and who the app is. */
export interface LiveConnection {
  address: string;
  /** Send it in the socket's first frame. The server reads it as it reads `X-Regular-Staff-Client`. */
  identity: DesktopClientIdentity;
}

/** Someone who can get the picture. Screens from before The Boss and Managers were on the list send no `kind`: a Worker. */
export type CaptureWorker = {
  id: string; conversation: string | null; title: string; manager: string; current?: boolean;
  kind?: 'chief' | 'manager' | 'ticket';
  /** The panel has no connection to a home, so the face comes with the name. */
  look?: { avatar: { character: string; eyes: string }; colour: string; black_and_white?: boolean };
};
export type CaptureSend = { worker: CaptureWorker; note: string; png: string };
export type CaptureReceipt = { status: 'sent' | 'queued' | 'check' } | { status: 'error'; reason: string };
export type CaptureRequest = { kind: 'point' } | { kind: 'workers' } | { kind: 'send'; send: CaptureSend };
export type CaptureAnswer = CaptureWorker[] | CaptureReceipt | null;
/** The keys that show a window to the staff. `code` is a letter or a digit, as in `KeyboardEvent.code`. */
export type CaptureKeys = { code: string; alt: boolean; shift: boolean; control: boolean; command: boolean };
/** `taken`: another app has the keys. */
export type CaptureKeysView = { keys: CaptureKeys; taken: boolean };
/** A small window of ours over another app. */
export type CaptureNotice =
  | { kind: 'sheet'; title: string; text: string; yes: string; no?: string; window?: boolean }
  | { kind: 'guide'; title: string; text: string; action?: string; stop?: boolean }
  | { kind: 'pill'; text: string; busy?: boolean }
  | { kind: 'keys'; over: boolean };
export type CapturePicture = {
  kind: 'picture'; png: string; workers: CaptureWorker[];
  /** Where the real window stands in the panel. */
  from: { x: number; y: number; w: number; h: number };
};
export interface CapturePanel {
  read(): Promise<CapturePicture | CaptureNotice>;
  /** The guide goes on to its next step. */
  onChange(listener: (view: CaptureNotice) => void): void;
  /** The first frame is there, and the notice has this size. The window shows now. */
  ready(size?: { width: number; height: number }): Promise<void>;
  send(send: CaptureSend): Promise<CaptureReceipt>;
  answer(yes: boolean): Promise<void>;
  /** False: another app has these keys. */
  keysAreFree(keys: CaptureKeys): Promise<boolean>;
  useKeys(keys: CaptureKeys): Promise<void>;
}

export interface RegularStaffBridge {
  capturePreview?(bounds: { x: number; y: number; width: number; height: number }): Promise<string>;
  onCapture?(listener: (request: CaptureRequest) => Promise<CaptureAnswer>): () => void;
  /** Mac only, from bridge 10. The listener gets the keys now and after each change. */
  onCaptureKeys?(listener: (view: CaptureKeysView) => void): () => void;
  /** Opens the sheet where the person presses the keys that they want. */
  changeCaptureKeys?(): Promise<void>;
  /** The sidebar can show an offer, including when the server has no update. */
  macUpdateAvailable(): Promise<boolean>;
  /** The shell supports a fresh Mac release check when Update opens. */
  supportsDesktopUpdate(): Promise<boolean>;
  /**
   * For a home that answers only a newer app. `install` takes the newest app and restarts, and only a `problem` comes back.
   * `needs` says what the person must do for it. Bridge 11 has it, but the first screens of a home can open in an older app.
   */
  updateForHome?(install: boolean): Promise<{ needs: string | null; problem: string | null }>;
  /** Read-only outcome for the workspace after the native page closes. */
  desktopUpdateResult(): Promise<DesktopUpdateResult | null>;
  /** Bundled update page only: a picture of the screen behind it, and the Mac app's version. */
  desktopUpdatePage(): Promise<{ backdrop: string | null; version: string }>;
  /** Bundled update page only. The native process owns the offer and confirmed run. */
  desktopUpdate(action: 'open' | 'openFailed' | 'ready' | 'status' | 'confirm' | 'retry' | 'dismiss'): Promise<DesktopUpdateView>;
  /** Native recovery page only: retry the rejected screen copy. */
  retryScreens(): Promise<boolean>;
  /** Setup only: the default local address. Does not connect. */
  localServerAddress(): Promise<string>;
  /** Setup only: cancel a change and return to the current server. */
  returnToServer(): Promise<void>;
  /** A home on this computer that is off because of its move to a new folder. Null when there is none. */
  homeMove(): Promise<HomeMoveState | null>;
  /** Starts a stopped move again. It goes on where it stopped. */
  continueHomeMove(): Promise<void>;
  /** Shows the report of a stopped move in its folder. */
  showHomeMoveReport(): Promise<void>;
  /** The server address the app holds, or null before the first one. Read-only in the app and setup. */
  storedServerAddress(): Promise<string | null>;
  /**
   * The server address and the app's identity, read together, or null before the first address.
   * The page opens its own WebSocket with them: a socket cannot pass through the `regularstaff://` relay.
   */
  liveConnection(): Promise<LiveConnection | null>;
  /** Whether macOS lets two fingers swipe between pages (System Settings, Trackpad). */
  swipeBetweenPages?(): Promise<boolean>;
  /** Subscribe to the end of each scroll, which tells the page that resting fingers lifted. */
  onScrollEnd?(listener: () => void): () => void;
  /** Gives the way to take a picture of the page as the person sees it, with the HTML on it. It is given once
   *  for each load of the screens. */
  pagePictures?(): (bounds: { x: number; y: number; width: number; height: number }) => Promise<string>;
  /** Subscribe to native resume events and return a function that removes the listener. */
  onResume?(listener: (resumedAt: number) => void): () => void;
  /**
   * Setup only: whether Tailscale is on for this Mac. Missing in apps before bridge version 4,
   * where setup skips its Tailscale step.
   */
  tailscaleIsOn?(): Promise<boolean>;
  linuxTailscale?(): Promise<'missing' | 'service' | 'login' | 'stopped' | 'on'>;
  /**
   * Setup only: the Regular Staff homes on this Mac's Tailscale account. Missing in apps before
   * bridge version 5, where setup does not offer to find a home.
   */
  findTailscaleHomes?(): Promise<TailscaleHomeSearch>;
  /** Setup only: open the Tailscale app, so that the person can switch accounts. Bridge version 5. */
  openTailscaleApp?(): Promise<void>;
  /**
   * App only, after a click: open setup's sharing steps for a home on this Mac, and say whether
   * it did. Never for a server elsewhere. Missing in apps before bridge version 7, where the
   * workspace keeps its "no Tailscale address" message.
   */
  openHomeSharing?(purpose: HomeSharingPurpose): Promise<boolean>;
  /** Setup only: why setup's sharing steps opened, or null when setup opened for another reason. */
  homeSharingStart?(): Promise<HomeSharingStart | null>;
  /**
   * Setup only: share the home on this Mac through Tailscale Serve, then use its Tailscale
   * address. A run that stopped part way continues. `asked`: the person pressed the button for
   * this run. Without it, only a run that already changed the home continues. Bridge version 7.
   */
  shareThisHome?(asked: boolean): Promise<HomeSharingResult>;
  /**
   * The home refused this Mac as removed. The native side asks the home again and, if it says so,
   * erases the app and returns to setup. Answers whether it erased.
   */
  checkDeviceRemoved(): Promise<boolean>;
  /**
   * Check that a Regular Staff server answers at the address, store it, and open the screens. Address page
   * only. With `continueSharing`, a home whose sharing did not finish, or that needs this Mac's new
   * name, opens the sharing steps. With `askThisMac`, setup first asks if agents work on this Mac too.
   */
  useServerAddress(address: string, continueSharing?: boolean, askThisMac?: boolean): Promise<ServerAddressResult>;
  /**
   * App only: ask in setup if agents work on this Mac too. False when there is nothing to ask:
   * this Mac has a home or works for one, or the person already answered for this home. Also false
   * without a click just before. An open question comes back by itself when the app starts. The
   * page goes on by itself. True: the app shows the question, and later opens the home at
   * `#/setup/agents?machine=<machine_id>` after a Yes, or at `#/setup/model` after a No. The call
   * only shows the question and never starts the join. Bridge version 8.
   */
  offerThisMac?(): Promise<boolean>;
  /** Setup only: whether the app waits for the answer to that question. Bridge version 8. */
  thisMacQuestion?(): Promise<boolean>;
  /** Setup only: the answer is No. The app keeps it and opens the home. Bridge version 8. */
  leaveThisMac?(): Promise<void>;
  /**
   * Setup only: the answer is Yes. Make this Mac a machine of the home, or follow the join that
   * runs. The feed of `onThisMacSetup` shows it. Then the app opens the home. Bridge version 8.
   */
  joinThisMac?(): Promise<ThisMacSetupView>;
  /**
   * Open the Mac share menu (AirDrop, Messages) with this home's iPhone connect link, after a
   * click. The app builds the link itself. Shells before this call lack it, so the page checks for it.
   */
  shareLink?(): Promise<void>;
  /**
   * Setup only: download the newest trusted home release and install it on this Mac, with no
   * terminal. A second call while setup runs joins that run. When it is done, the app stores the
   * address and opens the screens. Missing in apps before bridge version 6, where setup shows
   * the install command instead.
   */
  setUpThisMac?(): Promise<ThisMacSetupView>;
  /** Setup only: the current state of setting up this Mac. Bridge version 6. */
  thisMacSetup?(): Promise<ThisMacSetupView>;
  /** Subscribe to each change of the setup state, and return a function that removes the listener. */
  onThisMacSetup?(listener: (view: ThisMacSetupView) => void): () => void;
  /**
   * Setup only: put Regular Staff on a server over SSH, or join the setup that runs. The feed
   * shows its steps and its end. When it is done, the app opens the home. Bridge version 8.
   */
  setUpServer?(start: ServerSetupStart): Promise<ServerSetupView>;
  /** Setup only: the current state of the server setup. Bridge version 8. */
  serverSetup?(): Promise<ServerSetupView>;
  /** Setup only: stop the setup, also on the server, or put its result away. Bridge version 8. */
  cancelServerSetup?(): Promise<void>;
  /** Setup only: open the page of Tailscale that the server waits for once more. Bridge version 8. */
  openServerSetupPage?(): Promise<void>;
  /** Setup only: each change of the server setup. Returns a function that removes the listener. */
  onServerSetup?(listener: (view: ServerSetupView) => void): () => void;
  /**
   * Setup only: the line that the person runs on the server instead, or null when it cannot work
   * now. `findNewServer` then finds the home that came after this call, without those in `notMine`. Bridge version 8.
   */
  serverSetupCommand?(): Promise<string | null>;
  findNewServer?(notMine?: string[]): Promise<NewServerSearch>;
}

/** The page that every iPhone connect link opens. The same address as in web/src/lib/iphone/connectLink.ts. */
export const IPHONE_CONNECT_PAGE = 'https://regularstaff.com/connect';

/** The native window's state, which the main process sends to the page as it changes. */
export interface DesktopWindowState {
  focused: boolean;
  fullScreen: boolean;
}

/** The channel that carries `DesktopWindowState` from the main process to the page. */
export const WINDOW_STATE_CHANNEL = 'regular-staff:window-state';

/** The channel that carries `ThisMacSetupView` from the main process to setup. */
export const THIS_MAC_SETUP_CHANNEL = 'regular-staff:this-mac-setup';

/** The channel that carries `ServerSetupView` from the main process to setup. */
export const SERVER_SETUP_CHANNEL = 'regular-staff:server-setup';

/** The channel that carries the native resume time to the workspace. */
export const RESUME_CHANNEL = 'regular-staff:resume';

/** The channel that tells the page that a scroll ended. */
export const SCROLL_END_CHANNEL = 'regular-staff:scroll-end';

/** Each call travels on the channel `regular-staff:<method name>`. */
export function bridgeChannel(method: keyof RegularStaffBridge): string {
  return `regular-staff:${method}`;
}
