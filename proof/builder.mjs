// Throwaway: builds the desktop app as .deb and as two AppImage kinds. Nothing is published.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
const desktop = resolve('desktop');
process.chdir(desktop);
writeFileSync('build/proof_diag.js', readFileSync('../proof/diag.js'));
const require = createRequire(join(desktop, 'package.json'));
const { load } = require('js-yaml');
const { build, Platform, Arch } = require('electron-builder');
const base = load(readFileSync('electron-builder.yml', 'utf8'));
delete base.mac; delete base.dmg; delete base.publish;
for (const [name, target, appimage] of [['deb', 'deb', '0.0.0']]) {
  const config = {
    ...base, publish: null, toolsets: { appimage },
    executableName: 'regular-staff',
    extraMetadata: { version: '0.0.1', main: 'build/proof_diag.js', homepage: 'https://regularstaff.com', author: 'Regular Staff <noreply@regularstaff.com>' },
    directories: { output: resolve('../proof-out', name) },
    linux: { synopsis: 'Regular Staff', description: 'Regular Staff for Linux.', icon: 'resources/icon.png', category: 'Office', maintainer: 'Regular Staff <noreply@regularstaff.com>',
      executableName: 'regular-staff', artifactName: `Regular-Staff-${name}.\${ext}` },
    deb: { packageName: 'regular-staff', compression: 'xz', depends: ['libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'git'] },
  };
  const file = resolve('../proof-out-' + name + '.json');
  writeFileSync(file, JSON.stringify(config));
  await build({ projectDir: desktop, targets: Platform.LINUX.createTarget([target], Arch.x64), publish: 'never', config: file });
}
