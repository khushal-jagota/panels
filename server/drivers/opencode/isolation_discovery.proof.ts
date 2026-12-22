/**
 * An offline proof that a refused OpenCode isolation setup turns into fixed, safe discovery
 * guidance (test-only).
 *
 * Run it with `node server/drivers/opencode/isolation_discovery.proof.ts`.
 *
 * This is a standalone proof, not a counted Vitest case: the server runtime suite sits at its
 * approved case ceiling, and this ticket keeps that ceiling. It mirrors the `*.proof.ts` pattern
 * of `server/drivers/testing/network_isolation.proof.ts`.
 *
 * It drives the real OpenCode discovery catalog with an isolated provider home whose reserved slot
 * is a symlink to a disposable account directory, the equivalent combined path to the private
 * isolation probe. `configuration()` raises the real `OpencodeIsolationRefused` before any process
 * starts, so discovery renders fixed guidance, with no spawn, no login advice, no path and no raw
 * error text. It then checks a secret-bearing refusal and a same-phrase lookalike of the wrong
 * type directly against the catalog hook. Every path and secret is synthetic; nothing reaches a
 * network and no real agent runs.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { RecordingBackendProbeEnvironment } from '../../conversation/snapshot/recording_environment.ts';
import { create_catalog } from '../acp/catalog.ts';
import { catalog } from './catalog.ts';
import { OpencodeIsolationRefused } from './configuration.ts';

const SECRET = 'xtok-SECRET-7f3a9';
const GUIDANCE =
  'OpenCode isolation is misconfigured. Check the private provider directory on this machine.';

async function discover(environment: Record<string, string>) {
  const host = { environment, child_processes: new ChildProcesses() };
  const { status, shutdown } = create_catalog(catalog, host);
  const probe_environment = new RecordingBackendProbeEnvironment();
  probe_environment.executables.set('opencode', process.execPath);
  probe_environment.outcomes.set(JSON.stringify([process.execPath, '--version']), {
    exit_code: 0,
    standard_output: '1.19.6\n',
    standard_error: '',
  });
  try {
    return await status.probe({
      environment: probe_environment,
      refresh: true,
      discover_update_advisory: false,
      now: new Date(0),
    });
  } finally {
    await shutdown();
  }
}

async function real_refusal_proof() {
  // Installer layout: PLAN_EXECUTOR_ROOT=<base>/data, providers sibling, reserved slot
  // <providers>/opencode. The slot is a symlink to a disposable account directory, which the real
  // configuration() refuses before any process starts.
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'opencode-iso-')));
  try {
    const data = join(base, 'data');
    const providers = join(base, 'providers');
    const account = join(base, 'account');
    mkdirSync(data, { recursive: true });
    mkdirSync(providers, { recursive: true });
    mkdirSync(join(account, 'secret-store'), { recursive: true });
    const slot = join(providers, 'opencode');
    symlinkSync(account, slot);
    const draft = await discover({
      ...(process.env as Record<string, string>),
      PLAN_EXECUTOR_ROOT: data,
      OPENCODE_CONFIG_DIR: slot,
    });
    assert.ok(draft.diagnoses.includes(GUIDANCE), `guidance: ${JSON.stringify(draft.diagnoses)}`);
    const text = draft.diagnoses.join(' ');
    // No login advice, no raw reason text, no startup claim, no filesystem path.
    assert.ok(!text.includes('opencode auth login'), 'login advice shown for a setup refusal');
    assert.ok(!text.includes('refusing to use the shared account'), 'raw error text leaked');
    assert.ok(!text.includes('did not finish starting up'), 'spawn/startup path was taken');
    assert.ok(!text.includes(base), 'account path leaked');
    assert.ok(!text.includes(account), 'account path leaked');
    assert.deepEqual(draft.available_models, []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

function hook_proof() {
  const hook = catalog.environment_error;
  assert.ok(hook, 'opencode catalog defines environment_error');
  // A recognized refusal carrying a secret renders fixed guidance, never the error text.
  assert.equal(hook(new OpencodeIsolationRefused(`misconfigured ${SECRET}`)), GUIDANCE);
  // A same-phrase lookalike of the wrong type is not matched: recognition is by type, not text.
  assert.equal(hook(new Error(`OpenCode isolation is misconfigured ${SECRET}`)), null);
  assert.equal(hook(new Error('ACP connection closed')), null);
}

async function main() {
  hook_proof();
  await real_refusal_proof();
  console.log('OpenCode isolation discovery proof passed.');
  process.exit(0);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
