/**
 * An offline proof for the shared ACP model-discovery failure diagnosis (test-only).
 *
 * Run it with `node server/drivers/acp/catalog.proof.ts`.
 *
 * This is a standalone proof, not a counted Vitest case: the server runtime suite sits at its
 * approved case ceiling, and this ticket keeps that ceiling. It mirrors the `*.proof.ts` pattern
 * already used for `server/drivers/testing/network_isolation.proof.ts`.
 *
 * It proves that `classify_catalog_failure` turns each failure class into a safe, neutral card
 * diagnosis, and that scripted peers driving the real discovery wire produce the same safe result
 * end to end. A synthetic driver stands in for every product driver, so this proof names none. The
 * peers are synthetic Node processes that speak the ACP wire over stdio. They use synthetic
 * secrets, reach no network and need no real agent. The secret never reaches a card diagnosis.
 *
 * The real OpenCode isolation case (a real `OpencodeIsolationRefused` through the optional
 * `environment_error` hook) is proven in `server/drivers/opencode/`, where naming that driver is
 * in place. This proof covers the shared mechanism with a synthetic recognized error.
 */
import assert from 'node:assert/strict';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import type { NewSessionResponse } from '@agentclientprotocol/sdk/unstable';
import type { AnyAgentDriver } from '../core/driver.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import { RecordingBackendProbeEnvironment } from '../../conversation/snapshot/recording_environment.ts';
import { classify_catalog_failure, create_catalog, type AcpCatalog } from './catalog.ts';

const SECRET = 'xtok-SECRET-7f3a9';
const SECRET_PATH = '/private/home/.config/creds';
const LABEL = 'Synthetic';
const SETUP = 'scripted login';
const STARTUP = `${LABEL} could not list models. ${LABEL} did not finish starting up. To check its setup, run \`${SETUP}\`.`;
const GENERIC = `${LABEL} could not list models.`;
const RECOGNIZED = 'Synthetic provider storage is misconfigured. Check its private directory.';

function synthetic_driver(login_command: string | null): AnyAgentDriver {
  return {
    driver_kind: 'scripted',
    client: { label: LABEL },
    manifest: {
      executable: { name: 'scripted' },
      launcher_environment_names: [],
      status_recipe: {
        executable_name: 'scripted',
        missing_binary_diagnosis: '`scripted` is not installed.',
        identity_arguments: null,
        login_command,
        registry_package_name: null,
        native_path_marker: null,
        native_update_command: null,
        manual_only_detail: 'no update',
      },
    },
  } as unknown as AnyAgentDriver;
}

function read_models(session: NewSessionResponse) {
  const option = session.configOptions?.find((o) => o.category === 'model');
  if (option?.type !== 'select' || !option.options.length)
    return Promise.resolve(answer({ diagnoses: ['no models offered'] }));
  const entries = option.options.flatMap((o) => ('value' in o ? [o] : o.options));
  return Promise.resolve(
    answer({
      models: entries.map(({ value, name }) => model({ model_id: value, display_name: name })),
      default_model_id: option.currentValue,
      complete: true,
    }),
  );
}

function catalog_for(program: string, extra: Partial<AcpCatalog> = {}): AcpCatalog {
  return {
    driver: synthetic_driver(SETUP),
    launch_args: ['-e', program],
    async environment() {
      return [];
    },
    read_models,
    sign_in_error: (error) =>
      error instanceof RequestError && error.code === -32000 ? 'needs provider sign-in' : null,
    ...extra,
  };
}

async function probe_peer(catalog: AcpCatalog) {
  const host = { environment: { ...process.env }, child_processes: new ChildProcesses() };
  const { status, shutdown } = create_catalog(catalog, host);
  const environment = new RecordingBackendProbeEnvironment();
  environment.executables.set('scripted', process.execPath);
  environment.outcomes.set(JSON.stringify([process.execPath, '--version']), {
    exit_code: 0,
    standard_output: '0.7.4\n',
    standard_error: '',
  });
  try {
    return await status.probe({
      environment,
      refresh: true,
      discover_update_advisory: false,
      now: new Date(0),
    });
  } finally {
    await shutdown();
  }
}

const WORKING_PEER = `
  const readline = require('node:readline');
  readline.createInterface({ input: process.stdin }).on('line', line => {
    const req = JSON.parse(line);
    if (!('id' in req)) return;
    const result = req.method === 'initialize'
      ? { protocolVersion: 1 }
      : req.method === 'session/new'
        ? { sessionId: 's1', configOptions: [{ id: 'model', name: 'Model', category: 'model',
            type: 'select', currentValue: 'm1',
            options: [{ value: 'm1', name: 'Model One' }, { value: 'm2', name: 'Model Two' }] }] }
        : {};
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
  });
`;

const POST_INIT_ERROR_PEER = `
  const readline = require('node:readline');
  readline.createInterface({ input: process.stdin }).on('line', line => {
    const req = JSON.parse(line);
    if (!('id' in req)) return;
    if (req.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } }) + '\\n');
      return;
    }
    process.stderr.write(${JSON.stringify(`db ${SECRET} at ${SECRET_PATH}\n`)});
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id,
      error: { code: -32603, message: ${JSON.stringify(`internal ${SECRET} ${SECRET_PATH}`)} } }) + '\\n');
  });
`;

class SyntheticSetupRefused extends Error {}

function classifier_proof() {
  const c = catalog_for('');
  const secret_error = new Error(`${SECRET} at ${SECRET_PATH}`);

  // A pre-spawn environment failure stays neutral when the driver recognizes nothing.
  assert.deepEqual(
    classify_catalog_failure(c, new Error('bad env'), {
      phase: 'environment',
      timed_out: false,
      cancelled: false,
    }).diagnoses,
    [GENERIC],
  );
  // A recognized pre-spawn error renders the driver's fixed, trusted guidance verbatim.
  const recognizing = catalog_for('', {
    environment_error: (error) => (error instanceof SyntheticSetupRefused ? RECOGNIZED : null),
  });
  assert.deepEqual(
    classify_catalog_failure(recognizing, new SyntheticSetupRefused(`${SECRET} ${SECRET_PATH}`), {
      phase: 'environment',
      timed_out: false,
      cancelled: false,
    }).diagnoses,
    [RECOGNIZED],
  );
  // After the process starts but before initialize: neutral startup plus the static setup check.
  assert.deepEqual(
    classify_catalog_failure(c, new Error('closed'), {
      phase: 'starting',
      timed_out: false,
      cancelled: false,
    }).diagnoses,
    [STARTUP],
  );
  // The setup check is omitted when the driver has no static login command.
  const no_setup = { ...c, driver: synthetic_driver(null) };
  assert.deepEqual(
    classify_catalog_failure(no_setup, new Error('closed'), {
      phase: 'starting',
      timed_out: false,
      cancelled: false,
    }).diagnoses,
    [`${LABEL} could not list models. ${LABEL} did not finish starting up.`],
  );
  // After initialize: generic neutral, no startup claim, no setup command.
  assert.deepEqual(
    classify_catalog_failure(c, new Error('later'), {
      phase: 'ready',
      timed_out: false,
      cancelled: false,
    }).diagnoses,
    [GENERIC],
  );
  // A timeout reads distinctly.
  assert.deepEqual(
    classify_catalog_failure(c, new Error('slow'), {
      phase: 'starting',
      timed_out: true,
      cancelled: false,
    }).diagnoses,
    [`${LABEL} could not list models. ${LABEL} did not respond in time.`],
  );
  // A cancellation shows nothing. Custody, caller and shutdown cancellations all set this flag.
  const stopped = classify_catalog_failure(c, new Error('stop'), {
    phase: 'starting',
    timed_out: false,
    cancelled: true,
  });
  assert.deepEqual(stopped.diagnoses, []);
  assert.equal(stopped.identity, null);
  // The driver sign-in test keeps precedence over every other class.
  const signed_out = new RequestError(-32000, 'auth');
  for (const phase of ['environment', 'starting', 'ready'] as const) {
    const result = classify_catalog_failure(c, signed_out, {
      phase,
      timed_out: true,
      cancelled: true,
    });
    assert.equal(result.identity?.status, 'unauthenticated');
    assert.deepEqual(result.diagnoses, []);
  }
  // No error text, executable path or wire data reaches any diagnosis.
  for (const phase of ['environment', 'starting', 'ready'] as const) {
    const text = classify_catalog_failure(c, secret_error, {
      phase,
      timed_out: false,
      cancelled: false,
    }).diagnoses.join(' ');
    assert.ok(!text.includes(SECRET), `secret leaked in ${phase}`);
    assert.ok(!text.includes(SECRET_PATH), `path leaked in ${phase}`);
  }
}

async function wire_proof() {
  // No-provider case: a peer that writes a secret to stderr and exits before initialize.
  const early = await probe_peer(
    catalog_for(
      `process.stderr.write(${JSON.stringify(`provider error ${SECRET} at ${SECRET_PATH}\n`)});process.exit(1);`,
    ),
  );
  assert.ok(
    early.diagnoses.includes(STARTUP),
    `startup diagnosis: ${JSON.stringify(early.diagnoses)}`,
  );
  const early_text = early.diagnoses.join(' ');
  assert.ok(!early_text.includes(SECRET), 'stderr secret leaked on early close');
  assert.ok(!early_text.includes(SECRET_PATH), 'stderr path leaked on early close');
  assert.ok(!early_text.includes(process.execPath), 'executable path leaked on early close');
  assert.deepEqual(early.available_models, []);

  // Normal catalog: a peer that completes startup lists its models with no diagnosis.
  const working = await probe_peer(catalog_for(WORKING_PEER));
  assert.deepEqual(working.diagnoses, []);
  assert.deepEqual(
    working.available_models.map((m) => m.model_id),
    ['m1', 'm2'],
  );

  // Protocol error after initialize: generic wording, no startup claim, no secret.
  const post = await probe_peer(catalog_for(POST_INIT_ERROR_PEER));
  assert.ok(post.diagnoses.includes(GENERIC));
  const post_text = post.diagnoses.join(' ');
  assert.ok(!post_text.includes('did not finish starting up'), 'post-init wrongly claimed startup');
  assert.ok(!post_text.includes(SECRET), 'post-init secret leaked');
  assert.ok(!post_text.includes(SECRET_PATH), 'post-init path leaked');

  // A recognized pre-spawn environment refusal renders fixed guidance, with no spawn and no leak.
  const refused = await probe_peer(
    catalog_for('', {
      async environment() {
        throw new SyntheticSetupRefused(`storage ${SECRET} at ${SECRET_PATH}`);
      },
      environment_error: (error) => (error instanceof SyntheticSetupRefused ? RECOGNIZED : null),
    }),
  );
  assert.ok(
    refused.diagnoses.includes(RECOGNIZED),
    `guidance: ${JSON.stringify(refused.diagnoses)}`,
  );
  assert.ok(!refused.diagnoses.join(' ').includes(SECRET), 'env secret leaked with guidance');

  // An unrecognized pre-spawn failure stays neutral.
  const unknown_env = await probe_peer(
    catalog_for('', {
      async environment() {
        throw new Error(`other ${SECRET} at ${SECRET_PATH}`);
      },
      environment_error: () => null,
    }),
  );
  assert.deepEqual(unknown_env.diagnoses, [GENERIC]);
}

async function main() {
  classifier_proof();
  await wire_proof();
  console.log('ACP discovery failure diagnosis proof passed.');
  process.exit(0);
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
