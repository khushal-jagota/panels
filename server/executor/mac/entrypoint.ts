#!/usr/bin/env node
/**
 * Installed machines, launchers and older updaters start from this exact path, so it must stay
 * here.
 */
import '../../core/take_settings.ts';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setFlagsFromString } from 'node:v8';
// Older Linux supervisors start this file with the host Node and track its PID.
if (process.platform === 'linux') {
  const root = resolve(import.meta.dirname, '../../..');
  const node = resolve(root, 'node/bin/node');
  if (process.execPath !== node && existsSync(resolve(root, 'mac-runtime.json'))) {
    if (!process.execve) throw new Error('Cannot start the packaged machine runtime.');
    process.env.PATH = resolve(root, 'node/bin') + ':' + process.env.PATH;
    process.execve(node, [node, ...process.argv.slice(1)]);
  }
}
const { main } = await import('../../cli/main.ts');
// Node 24 WASM wrapper lifetime race, tracked in nodejs/node issue 66366.
if (process.versions.node.startsWith('24.')) setFlagsFromString('--no-wasm-code-gc');
await main();
