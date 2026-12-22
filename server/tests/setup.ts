import { setFlagsFromString } from 'node:v8';
import { afterAll } from 'vitest';
import { clean_test_environment } from './clean_environment.ts';

// Node 24 has a WASM wrapper lifetime race, so set the flag at runtime; an execArgv V8 flag makes
// Worker construction fail.
if (process.versions.node.startsWith('24.')) setFlagsFromString('--no-wasm-code-gc');

// Vitest isolates worker environments from the global setup process.
afterAll(clean_test_environment());
