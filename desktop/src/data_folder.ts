// The app's data folder had the name Panels. The first start of this version moves its files.
import { app } from 'electron';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { INSTALLED_NAMES } from './installation_names';
import { jsonNames } from './stored_json';

const { mac_app_data } = INSTALLED_NAMES;
/** The names that move. It is in the new folder from before the first move to after the last. */
const UNFINISHED = 'moving-data-folder.json';

/** What each version of the app wrote. Other programs and people can have files in the folder too. */
const MADE_BY_APP = new RegExp(`^(?:${[
  'capture-keys', 'capture-permission', 'capture-shortcut', 'client-identity', 'connection-events', 'home_sharing', 'last_session',
  'net-log', 'no-address-yet', 'saved-data-move', 'server', 'servers', 'this-mac-answers', 'this-mac-question', 'window',
  '(?:confirmed-update|failures|handled-update)-[0-9a-f]+',
].join('|')})\\.json(?:\\.next)?$|^(?:screens|\\.updaterId|desktop-update-\\w{6})$`);
/** What Electron makes in the folder. A name that is not here stays in the old folder. */
const MADE_BY_ELECTRON = new RegExp(`^(?:${[
  'AggregationService', 'blob_storage', 'BrowsingTopicsSiteData', 'BrowsingTopicsState', 'Cache', 'Code Cache', 'component_crx_cache',
  'Conversions', 'Cookies', 'Crashpad', 'databases', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'declarative_performance_observer\\.db', 'DevToolsActivePort', 'Dictionaries', 'DIPS', 'Extension Rules', 'Extension Scripts',
  'Extension State', 'File System', 'first_party_sets\\.db', 'GPUCache', 'GPUPersistentCache', 'GraphiteDawnCache', 'GrShaderCache',
  'IndexedDB', 'InterestGroups', 'Local Extension Settings', 'Local State', 'Local Storage', 'MediaDeviceSalts', 'Network',
  'Network Persistent State', 'Partitions', 'Preferences', 'PrivateAggregation', 'QuotaManager', 'Reporting and NEL',
  'SCT Auditing Pending Reports', 'Secure Preferences', 'Service Worker', 'Session Storage', 'ShaderCache', 'Shared Dictionary',
  'shared_proto_db', 'SharedStorage', 'TransportSecurity', 'Trust Tokens', 'VideoDecodeStats', 'WebRTC Logs', 'webrtc_event_logs', 'WebStorage',
].join('|')})(?:-journal|-wal|-shm)?$`);
const isOurs = (name: string): boolean => MADE_BY_APP.test(name) || MADE_BY_ELECTRON.test(name);

function namesIn(folder: string): string[] {
  try { return readdirSync(folder); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Electron can make the new folder first, because it has the product name. Only the app itself saves JSON there. */
const isUsed = (folder: string): boolean => existsSync(folder) && jsonNames(folder).length > 0;

function namesToMove(from: string, to: string): string[] {
  const note = join(to, UNFINISHED);
  if (!existsSync(note)) return isUsed(to) ? [] : namesIn(from).filter(isOurs).sort();
  // What stands in the new folder has moved. The same name in the old folder was made later.
  const [old, moved] = [namesIn(from), namesIn(to)];
  return (JSON.parse(readFileSync(note, 'utf8')) as string[]).filter(name => old.includes(name) && !moved.includes(name));
}

function moveFiles(from: string, to: string): void {
  const note = join(to, UNFINISHED);
  const names = namesToMove(from, to);
  // Another start can finish the move before this one gets the lock.
  if (names.length === 0) return;
  if (!existsSync(note)) {
    mkdirSync(to, { recursive: true });
    for (const name of namesIn(to).filter(isOurs)) rmSync(join(to, name), { recursive: true });
    // After a power cut, the note must be complete or absent.
    writeFileSync(`${note}.next`, JSON.stringify(names), { flush: true });
    renameSync(`${note}.next`, note);
  }
  for (const name of names) renameSync(join(from, name), join(to, name));
}

/**
 * Call before anything uses the data folder. False: an app that runs still uses the earlier folder,
 * and it was told to come to the front.
 */
export function moveDataFolder(home = homedir()): boolean {
  const to = join(home, mac_app_data.newest);
  for (const earlier of mac_app_data.earlier) {
    const from = join(home, earlier);
    if (namesToMove(from, to).length > 0) {
      app.setPath('userData', from);
      if (!app.requestSingleInstanceLock()) return false;
      try { moveFiles(from, to); }
      catch (error) {
        app.releaseSingleInstanceLock();
        // The app still shows the error, and Electron then writes files. They must not mix with the person's.
        app.setPath('userData', mkdtempSync(join(tmpdir(), 'regular-staff-start-')));
        throw error;
      }
      app.releaseSingleInstanceLock();
    }
    rmSync(join(to, UNFINISHED), { force: true });
    try {
      if (readdirSync(from).every(name => name === '.DS_Store')) rmSync(join(from, '.DS_Store'), { force: true });
      rmdirSync(from);
    } catch { /* It is gone, or it still holds files that the app did not make. */ }
  }
  app.setPath('userData', to);
  return true;
}
