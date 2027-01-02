import { checkReport, recordDiscovery } from './server-count.mjs';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const requireServer = createRequire(new URL('../server/package.json', import.meta.url));
const { parse } = requireServer('yaml');
const inventoryPath = 'scripts/test-inventory.json';

function swiftSources(path) {
  if (!statSync(path).isDirectory()) return path.endsWith('.swift') ? [path] : [];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) return swiftSources(child);
    return entry.isFile() && entry.name.endsWith('.swift') ? [child] : [];
  });
}

function iphoneCases() {
  const ios = join(root, 'ios');
  const { targets } = parse(readFileSync(join(ios, 'project.yml'), 'utf8'));
  return Object.entries(targets).flatMap(([name, target]) => {
    if (target.type !== 'bundle.ui-testing') return [];
    return target.sources.flatMap((source) => swiftSources(join(ios, source.path ?? source))
      .flatMap((file) => {
        const swift = readFileSync(file, 'utf8');
        const methods = /^[\t ]*(?:@[^\n]*?[\t ]+)*(?:(?:final|override|private|fileprivate|internal|public|nonisolated)[\t ]+)*func[\t ]+(test\w+)[\t ]*\(\s*\)/gm;
        return Array.from(swift.matchAll(methods), ([, method]) => `${name} :: ${relative(ios, file)} :: ${method}`);
      }));
  });
}

function playwrightCases(config) {
  const directory = join(root, 'tests/e2e');
  const report = JSON.parse(execFileSync(process.execPath, [
    join(directory, 'node_modules/@playwright/test/cli.js'),
    'test', '--list', '--reporter=json', '--config', config,
  ], { cwd: directory, encoding: 'utf8' }));

  function collect(suite, parents) {
    const title = [...parents, suite.title];
    const cases = (suite.specs ?? []).flatMap((spec) => spec.tests.map((test) =>
      [...title, spec.title, test.projectName].filter(Boolean).join(' :: ')));
    return cases.concat((suite.suites ?? []).flatMap((child) => collect(child, title)));
  }
  return report.suites.flatMap((suite) => collect(suite, []));
}

function reportSuite(name, count, errors = []) {
  if (errors.length) {
    for (const error of errors) console.error(`${name}: ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`${name}: ${count} cases`);
  }
}

function checkSuite(name, discovered, inventory) {
  const { cases } = inventory;
  const found = new Set(discovered);
  const errors = [];
  if (found.size !== discovered.length) errors.push('Duplicate discovered case names.');
  for (const id of found) {
    if (typeof cases[id] !== 'string' || cases[id].trim() === '') {
      errors.push(`Give this case a reason in ${inventoryPath}: ${id}`);
    }
  }
  for (const id of Object.keys(cases)) {
    if (!found.has(id)) errors.push(`Remove or rename the inventory entry for ${id}`);
  }
  reportSuite(name, found.size, errors);
}

function checkVitest(name, path) {
  const report = JSON.parse(readFileSync(path, 'utf8'));
  const { numTotalTests, success } = report;
  if (success !== true || !Number.isSafeInteger(numTotalTests) || numTotalTests < 1) {
    throw new Error(`${name}: expected a successful Vitest report with at least one runtime case.`);
  }
  if (name === 'server' && process.env.SERVER_COUNT_SCOPE) {
    checkReport(report, process.env.SERVER_COUNT_SCOPE, process.env.SERVER_CASES);
  }
  reportSuite(name, numTotalTests);
}

async function countVitestCases(suite) {
  // Vitest's list omits skipped cases, while the final JSON report counts them.
  process.chdir(join(root, suite));
  const requireSuite = createRequire(join(process.cwd(), 'package.json'));
  const { createVitest } = await import(requireSuite.resolve('vitest/node'));
  const context = await createVitest('test', { watch: false, run: true });
  try {
    const { testModules, unhandledErrors } = await context.collect();
    if (unhandledErrors.length) throw unhandledErrors[0];
    if (suite === 'server' && process.env.SERVER_COUNT_SCOPE) recordDiscovery(context, testModules);
    let count = 0;
    for (const file of testModules) {
      for (const group of [file, ...file.children.allSuites()]) {
        const [error] = group.errors();
        if (error) throw error;
      }
      count += Array.from(file.children.allTests()).length;
    }
    if (!count) throw new Error(suite + ': expected Vitest cases.');
    return count;
  } finally {
    await context.close();
  }
}

const [mode, suite, report, ...extra] = process.argv.slice(2);
const inventory = JSON.parse(readFileSync(join(root, inventoryPath), 'utf8'));
if (!mode) {
  checkSuite('iphone', iphoneCases(), inventory.iphone);
  checkSuite('chromium', playwrightCases('playwright.config.ts'), inventory.chromium);
  checkSuite('electron', playwrightCases('desktop.config.ts'), inventory.electron);
} else if (['server', 'web'].includes(suite) && extra.length === 0) {
  if (mode === '--vitest' && report) {
    checkVitest(suite, report);
  } else if (mode === '--list' && !report) {
    const count = await countVitestCases(suite);
    reportSuite(suite, count);
  } else {
    throw new Error('Expected --list <suite> or --vitest <suite> <report>.');
  }
} else {
  throw new Error('Expected server or web suite.');
}
