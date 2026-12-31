import { APP_SCHEME } from './app_address';
import { words } from './this_computer/system';
import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { readJson, removeJson, writeJson } from './stored_json';
import { DESKTOP_BRIDGE_VERSION } from './bridge_version';
import type { DesktopClientIdentity } from './bridge';

let deviceId: string | null = null;
let macName: string | null = null;

/** What the Devices list calls this Mac: its name in System Settings, General, About. */
function computerName(): string {
  if (macName !== null) return macName;
  let name = '';
  try {
    if (process.platform === 'darwin')
      name = execFileSync('scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2_000 }).trim();
  } catch {
    // Fall back to the host name below.
  }
  macName = Array.from(name || hostname().replace(/\.local$/, '') || words.computer).slice(0, 80).join('').trim();
  return macName;
}

/** After Remove: the next identity is a new installation. */
export function forgetDesktopIdentity(): void {
  removeJson('client-identity.json');
  deviceId = null;
}

/** This installation's identity: the one value behind every request and socket. */
export function desktopIdentity(): DesktopClientIdentity {
  if (deviceId === null) {
    const stored = readJson<{ device_id?: unknown }>('client-identity.json');
    deviceId = typeof stored?.device_id === 'string' && stored.device_id ? stored.device_id : randomUUID();
    if (stored?.device_id !== deviceId) writeJson('client-identity.json', { device_id: deviceId });
  }
  return {
    kind: 'desktop',
    device_id: deviceId,
    // The server stores the identity with its fields in this order.
    version: app.getVersion(),
    name: computerName(),
    bridge_version: DESKTOP_BRIDGE_VERSION,
    failure_records_version: 1,
    closed_pages: 1,
    address_scheme: APP_SCHEME,
  };
}

/** Native identity replaces any identity that the renderer supplied. */
export function desktopIdentityHeaders(): Record<string, string> {
  // HTTP needs ASCII here. JSON escapes each UTF-16 code unit, including both halves of an emoji.
  const value = JSON.stringify(desktopIdentity()).replace(/[^ -~]/g, unit =>
    '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0'));
  // A home from before the new name reads only the second one.
  return { 'X-Regular-Staff-Client': value, 'X-Panels-Client': value };
}
