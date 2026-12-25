import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const SHARED = join(import.meta.dirname, '../../assets');

/** Lists each file that the app on a phone keeps for a start with no connection (web/src/lib/phone/savedStart.ts).
 * @returns {import("vite").Plugin}
 */
export function startFiles() {
  return {
    name: 'phone-start-files',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const shared = readdirSync(SHARED, { recursive: true, withFileTypes: true })
        // The first setup needs a connection.
        .filter((entry) => entry.isFile() && !entry.parentPath.endsWith('setup-office'))
        .map((entry) => `/assets${entry.parentPath.slice(SHARED.length)}/${entry.name}`);
      const built = Object.keys(bundle).filter((name) => name.startsWith('assets/')).map((name) => `/_app/${name}`);
      this.emitFile({ type: 'asset', fileName: 'start-files.json', source: JSON.stringify([...built, ...shared].sort()) });
    }
  };
}
