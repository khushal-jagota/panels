#!/usr/bin/env node
/**
 * Installed machines, launchers and older updaters start from this exact path, so it must stay
 * here.
 */
import { main } from '../../cli/main.ts';
import { setFlagsFromString } from 'node:v8';
// Node 24 WASM wrapper lifetime race, tracked in nodejs/node issue 66366.
if (process.versions.node.startsWith('24.')) setFlagsFromString('--no-wasm-code-gc');
await main();
