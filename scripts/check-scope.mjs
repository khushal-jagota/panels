import { execFileSync } from 'node:child_process';

export function changedFiles(base, tree) {
  const diff = execFileSync('git', ['diff', '--raw', '-z', '--no-renames', base, tree, '--'], { encoding: 'utf8' });
  const parts = diff.split('\0');
  const paths = [];
  for (let i = 0; i < parts.length - 1; i += 2) {
    // Deletions, renames, executable files and links require all checks.
    if (!/^:(000000|100644) 100644 [a-f0-9]+ [a-f0-9]+ [AM]$/.test(parts[i])) return [];
    paths.push(parts[i + 1]);
  }
  return paths;
}

const full = { types: true, server: 'all', web: true, browser: true, desktop: true };

export function checkScope(paths) {
  if (!paths.length) return full;
  const scope = { types: false, server: 'none', web: false, browser: false, desktop: false };
  for (const path of paths) {
    if (/^docs\/[^/]+\.md$/.test(path) || ['ios/README.md', 'ios/Review.md'].includes(path)) continue;
    if (/^server\/.+\.test\.ts$/.test(path) || path === 'server/ios_compatibility/review.json') {
      scope.types = true;
      scope.server = 'all';
    } else if (/^ios\/.+\.swift$/.test(path)) {
      // The merged-tree inventory lists Swift tests. The web reads theme colors and timings.
      scope.types = true;
      if (scope.server === 'none') scope.server = 'imports';
      scope.web = true;
    } else if (/^desktop\/(src|scripts)\/.+\.(ts|cjs|mjs|sh)$/.test(path)) {
      scope.desktop = true;
    } else if (
      /^(web\/site|site)\/.+\.(css|html|jpg|js|json|md|mjs|png|tgz|ts|txt|webp|woff2|xml)$/.test(path) ||
      path === 'site/_headers' || path === 'site/_redirects'
    ) {
      // The web suite checks generated pages and pictures. Desktop builds the web app.
      scope.types = scope.web = scope.desktop = true;
      if (scope.server !== 'all') scope.server = 'upgrades';
    } else if (/^tests\/e2e\/[^/]+\.spec\.ts$/.test(path)) {
      // Desktop type checks the whole browser project.
      scope.types = scope.browser = scope.desktop = true;
    } else if (/^web\/tests\/.+\.test\.ts$/.test(path)) {
      scope.types = scope.web = true;
    } else {
      // Includes shared imports, package inputs, skill texts and workflow changes.
      return full;
    }
  }
  return scope;
}
