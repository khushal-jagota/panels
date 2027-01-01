import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, type Page } from '@playwright/test';
import { REPO_ROOT, WAIT_MS } from './server.ts';

const DESKTOP = join(REPO_ROOT, 'desktop');

export interface DesktopApp {
  app: ElectronApplication;
  window: Page;
  userData: string;
  openedOutside(): Promise<string[]>;
}

export interface DesktopLaunch {
  localServerAddress: string;
  userData?: string;
}

export function newDesktopUserData(): string {
  return mkdtempSync(join(tmpdir(), 'regular-staff-desktop-'));
}

export async function launchDesktopApp(launch: DesktopLaunch): Promise<DesktopApp> {
  const userData = launch.userData ?? newDesktopUserData();
  // Tailscale is on, and names no account: setup asks for nothing, finds no home and offers the address.
  const tailscale = join(userData, 'tailscale');
  writeFileSync(tailscale, `#!/bin/sh\necho '{"BackendState":"Running"}'\n`, { mode: 0o755 });
  const hook = process.env.REGULAR_STAFF_DESKTOP_MAIN_HOOK;
  const executablePath = createRequire(join(DESKTOP, 'package.json'))('electron') as string;
  const app = await _electron.launch({
    executablePath,
    // The VPS and CI runners have no setuid sandbox helper.
    args: hook ? ['-r', hook, DESKTOP, '-ApplePersistenceIgnoreState', 'YES'] : [DESKTOP, '--no-sandbox'],
    env: {
      ...process.env,
      REGULAR_STAFF_DESKTOP_USER_DATA: userData,
      REGULAR_STAFF_LOCAL_SERVER_ADDRESS: launch.localServerAddress,
      REGULAR_STAFF_TAILSCALE_CLI: tailscale,
    },
    timeout: WAIT_MS * 3,
  });
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { openedOutside?: string[] }).openedOutside = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
  // The first start with data of the earlier address opens hidden windows before this one.
  const isShown = (page: Page) => !page.url().includes('/saved-data-move');
  await app.firstWindow();
  const window = app.windows().find(isShown) ?? (await app.waitForEvent('window', { predicate: isShown }));
  return {
    app,
    window,
    userData,
    openedOutside: () => app.evaluate(() => [...((globalThis as { openedOutside?: string[] }).openedOutside ?? [])]),
  };
}

/** An app that has no server yet says hello first. */
export async function leaveHello(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Set up', exact: true }).click();
}

/** First launch always requires the person's explicit choice. This Mac finds the server that already answers. */
export async function connectThisMac(page: Page): Promise<void> {
  await leaveHello(page);
  await page.getByRole('button', { name: process.platform === 'linux' ? /^This computer/ : /^This Mac/ }).click();
  await page.getByRole('button', { name: 'Connect to it', exact: true }).click();
}

/** The typed address is the way on when Tailscale shows no home. */
export async function openAddressForm(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'I already use Regular Staff on another computer' }).click();
  await page.getByRole('button', { name: 'Enter an address' }).click();
  await page.waitForSelector('#address-form', { timeout: WAIT_MS });
}

export async function waitForScreens(window: Page, readySelector: string): Promise<void> {
  await window.waitForSelector(readySelector, { timeout: WAIT_MS * 2 });
  await window.waitForFunction(
    () => {
      const debug = (window as unknown as { __plannerDebug?: { sseReconciliations: number } }).__plannerDebug;
      return debug !== undefined && debug.sseReconciliations >= 1;
    },
    undefined,
    { timeout: WAIT_MS },
  );
}
