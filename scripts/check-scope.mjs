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

// The server reads iPhone and web source, and browser failures have crossed both
// app and site boundaries. Keep the whole set for shared or unfamiliar paths.
export function checkScope(paths) {
  const full = { server: 'all', web: 'all', browser: 'all' };
  if (!paths.length) return full;
  const changed = paths.filter(path => path !== 'README.md' && !/^docs\/.+\.md$/.test(path));
  if (!changed.length) return { server: 'imports', web: 'site', browser: 'none' };
  if (changed.every(path => /^(site|web\/site)\//.test(path))) {
    return {
      server: 'upgrades',
      web: 'all',
      browser: changed.some(path => path.startsWith('web/site/')) ? 'all' : 'none',
    };
  }
  // Web tests read theme colors and motion timings from Swift.
  if (changed.every(path => /^ios\/Panels\/.+\.swift$/.test(path)))
    return { server: 'imports', web: 'all', browser: 'all' };
  if (changed.every(path => /^tests\/e2e\/[^/]+\.spec\.ts$/.test(path)))
    return { server: 'imports', web: 'site', browser: 'all' };
  if (changed.every(path => /^server\/.+\.test\.ts$/.test(path)))
    return { server: 'all', web: 'site', browser: 'none' };
  if (changed.every(path => /^web\/tests\/.+\.test\.ts$/.test(path)))
    return { server: 'imports', web: 'all', browser: 'none' };
  if (changed.every(path => /^server\/executor\/machine\/testing\/native(_app)?_join_rehearsal\.ts$/.test(path)))
    return { server: 'imports', web: 'site', browser: 'none' };
  return full;
}
