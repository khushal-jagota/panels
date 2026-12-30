// Run from desktop/ after the web build. See docs/desktop.md for the desktop checks.
// On every new Fedora release, double click the unsigned RPM in Files and open the
// installed app from the menu. Report a refusal immediately. A terminal install cannot prove this.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Arch, build, Platform } from 'electron-builder';
import { INSTALLED_NAMES } from '../../server/installation/names.ts';

const [version, destination, minimumPackage] = process.argv.slice(2);
const validVersion = value => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) &&
  value.split('.').every(part => Number.isSafeInteger(Number(part)));
if (!validVersion(version) || !destination || (minimumPackage !== undefined && !validVersion(minimumPackage)))
  throw new Error('Usage: node scripts/build_linux.mjs VERSION OUTPUT [MINIMUM_PACKAGE]');
const output = resolve(destination);
process.chdir(resolve(import.meta.dirname, '..'));
const homepage = 'https://regularstaff.com';
const name = INSTALLED_NAMES.linux_app.newest;
const title = INSTALLED_NAMES.linux_app_title.newest;
const launcher = INSTALLED_NAMES.linux_app_launcher.newest;
const folder = `/opt/${name}`;
const executable = `${folder}/${name}`;
const desktopName = `${name}.desktop`;
const run = (tool, ...args) => execFileSync(tool, args, { stdio: 'inherit' });

mkdirSync(output, { recursive: true });
const work = mkdtempSync(join(output, 'linux-'));
const root = join(work, 'root');
function file(path, text, mode = 0o644) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text, { mode });
}

async function stage() {
  const compiled = join(work, 'build');
  run(process.execPath, 'node_modules/typescript/bin/tsc', '-p', '.', '--outDir', compiled);
  copyFileSync('src/updates/linux_public_keys.json', join(compiled, 'updates/linux_public_keys.json'));
  run(process.execPath, 'scripts/pack_web.mjs', join(compiled, 'packed'));
  const config = join(work, 'linux.json');
  writeFileSync(config, JSON.stringify({
    directories: { output: join(work, 'dist') },
    files: [{ from: compiled, to: 'build' }, 'package.json'],
    extraMetadata: { version, desktopName, name, description: title, main: 'build/updates/linux_entry.js' },
    linux: { executableName: name, syncDesktopName: true },
  }));
  await build({ targets: Platform.LINUX.createTarget('dir', Arch.x64), config, publish: 'never' });
  mkdirSync(join(root, 'opt'), { recursive: true });
  renameSync(join(work, 'dist/linux-unpacked'), join(root, folder));
  const { DESKTOP_BRIDGE_VERSION: bridge } = await import(join(compiled, 'bridge_version.js'));
  file(`${folder}/${INSTALLED_NAMES.linux_app_release.newest}`, JSON.stringify({ version, bridge }));
  file(`${folder}/${launcher}`, `#!/bin/sh
unset NODE_OPTIONS
ELECTRON_RUN_AS_NODE=1 exec "${executable}" "${folder}/resources/app.asar/build/updates/linux_launcher.js"
`, 0o755);
  file(`usr/share/applications/${desktopName}`, `[Desktop Entry]
Type=Application
Name=${title}
Exec=${folder}/${launcher}
Icon=${name}
StartupWMClass=${name}
Categories=Office;
`);
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    const dimensions = `${size}x${size}`;
    const icons = join(root, 'usr/share/icons/hicolor', dimensions, 'apps');
    mkdirSync(icons, { recursive: true });
    run('convert', 'resources/icon.png', '-resize', dimensions, join(icons, `${name}.png`));
  }
}

async function archive() {
  const app = join(root, folder);
  const probe = 'if (typeof process.execve !== "function") process.exit(1); process.stdout.write("ready")';
  try {
    const result = execFileSync(join(app, name), ['-e', probe], {
      env: { ELECTRON_RUN_AS_NODE: '1' }, timeout: 15_000,
    });
    if (result.toString() !== 'ready') throw new Error();
  } catch {
    throw new Error('The Linux launcher needs Electron Node mode and process.execve. Check the packaged Electron build.');
  }
  const path = INSTALLED_NAMES.linux_app_archive.newest;
  const target = join(output, path);
  run('tar', '--mode=u+rwX,go-rwx', '-czf', target, '-C', app, '.');
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(target)) hash.update(chunk);
  const list = `version: ${version}\npath: ${path}\nsha512: ${hash.digest('base64')}\n`;
  writeFileSync(join(output, INSTALLED_NAMES.linux_app_list.newest),
    list + (minimumPackage ? `minimumPackage: ${minimumPackage}\n` : ''));
}

function rpm() {
  const spec = join(work, 'app.spec');
  // Keep the Electron binaries identical in both packages.
  writeFileSync(spec, `%global __os_install_post %{nil}
%global _build_id_links none
# Electron loads these libraries from its own directory.
%global __provides_exclude_from ^${folder}/.*$
%global __requires_exclude ^lib(EGL|GLESv2|ffmpeg|vk_swiftshader|vulkan)[.]so([.]1)?[(]
Name: ${name}
Version: ${version}
Release: 1
Summary: ${title}
License: Proprietary
URL: ${homepage}
Requires: git, unzip, tar, xdg-utils, libnotify, util-linux-core
%description
${title}
%install
mkdir -p "%{buildroot}"
cp -a "%{_topdir}/root/." "%{buildroot}/"
%files
${folder}
/usr/share/applications/${desktopName}
/usr/share/icons/hicolor/*/apps/${name}.png
`);
  run('rpmbuild', '--define', `_topdir ${work}`, '-bb', spec);
  const rpmFile = `${name}-${version}-1.x86_64.rpm`;
  renameSync(join(work, 'RPMS/x86_64', rpmFile), join(output, rpmFile));
}

function deb() {
  file('DEBIAN/control', `Package: ${name}
Version: ${version}-1
Architecture: amd64
Maintainer: ${title} <noreply@regularstaff.com>
Homepage: ${homepage}
Depends: git, unzip, tar, xdg-utils, util-linux, libnotify4, libc6 (>= 2.39), libgtk-3-0t64, libnss3, libasound2t64, libgbm1, libxss1, libxtst6, libx11-xcb1
Description: ${title}
`);
  // Ubuntu restricts unprivileged user namespaces. Allow only the packaged executable.
  const profile = `/etc/apparmor.d/${name}`;
  file(profile, `abi <abi/4.0>,
include <tunables/global>
profile ${name} ${executable} flags=(unconfined) {
  userns,
}
`);
  for (const [script, action, option] of [['postinst', 'configure', '-r'], ['prerm', 'remove', '-R']]) {
    file(`DEBIAN/${script}`, `#!/bin/sh
set -e
if [ "$1" = ${action} ] && [ -d /sys/kernel/security/apparmor ] && command -v apparmor_parser >/dev/null; then
  apparmor_parser ${option} ${profile}
fi
`, 0o755);
  }
  run('dpkg-deb', '--root-owner-group', '--build', root, join(output, `${name}_${version}-1_amd64.deb`));
}

try {
  await stage();
  await archive();
  rpm();
  deb();
} finally {
  rmSync(work, { recursive: true, force: true });
}
