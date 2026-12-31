// Build the migration tool inside the bundle before electron-builder signs nested code.
const { execFileSync } = require('node:child_process');
const { mkdirSync } = require('node:fs');
const { join } = require('node:path');

exports.afterPack = ({ appOutDir, electronPlatformName, packager }) => {
  if (electronPlatformName !== 'darwin') return;
  // DMG item names do not expand the productName macro.
  const app = packager.config.dmg.contents.find(item => item.type === 'file');
  app.name = packager.appInfo.productName + '.app';
  const helpers = join(appOutDir, 'Panels.app', 'Contents', 'Helpers');
  mkdirSync(helpers, { recursive: true });
  execFileSync('xcrun', [
    'clang', '-arch', 'arm64', '-mmacosx-version-min=12.0', '-fobjc-arc', '-Wno-deprecated-declarations',
    '-framework', 'AppKit', '-framework', 'CoreGraphics', '-framework', 'Carbon', join(__dirname, '../mac/front_window.m'),
    '-o', join(helpers, 'front-window'),
  ], { stdio: 'inherit' });
  execFileSync('xcrun', [
    'clang', '-arch', 'arm64', '-mmacosx-version-min=12.0', '-fobjc-arc', '-Wno-deprecated-declarations',
    '-framework', 'AppKit', '-framework', 'CoreServices', join(__dirname, '../mac/rename.m'),
    '-o', join(helpers, 'rename-app'),
  ], { stdio: 'inherit' });
};
