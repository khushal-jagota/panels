import { merge_card } from './logic/catalog.ts';
import { snapshot_json } from './presentation.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { codex_manifest } from '../../drivers/codex/manifest.ts';
import { expect, test } from 'vitest';
import { scripted_manifest } from '../../drivers/testing/registry.ts';
import type { BackendIdentity } from './contracts.ts';
import { answer, model } from './catalogs/readers.ts';
import { identity } from './identity.ts';
import { probe_card } from './probe.ts';
import { RecordingBackendProbeEnvironment } from './recording_environment.ts';

// Risk: an identity that a catalog read supplies misses the shared sign-in wording.
test('a catalog login gets shared wording and failed card reads retain only compatible facts', async () => {
  const environment = new RecordingBackendProbeEnvironment();
  environment.executables.set('scripted', '/synthetic/scripted');
  const diagnoses = async (found: BackendIdentity) =>
    (
      await probe_card(
        {
          driver_kind: 'scripted',
          manifest: scripted_manifest('scripted'),
          read_identity: null,
          read_catalog: async () =>
            answer({ identity: found, diagnoses: ['The scripted catalog lists no models.'] }),
        },
        {
          environment,
          refresh: true,
          discover_update_advisory: false,
          now: new Date(0),
        },
      )
    ).diagnoses;
  const unreadable_version =
    '`scripted --version` did not report a version, so Regular Staff cannot tell which one is installed.';
  expect(await diagnoses(identity('unauthenticated'))).toEqual([
    unreadable_version,
    '`scripted` is not signed in.',
    'The scripted catalog lists no models.',
  ]);
  expect(await diagnoses(identity('unknown'))).toEqual([
    unreadable_version,
    'Regular Staff could not read who `scripted` is signed in as.',
    'The scripted catalog lists no models.',
  ]);
  expect(await diagnoses(identity('authenticated'))).toEqual([
    unreadable_version,
    'The scripted catalog lists no models.',
  ]);

  // Each source can fail while the others answer. Use the same executable and account.
  const path = '/synthetic/.local/lib/node_modules/@openai/codex/bin/codex';
  environment.executables.set('codex', path);
  environment.writable_prefixes.add('/synthetic/.local');
  const key = parse_backend_instance_id('codex');
  const error = new Error('/private/token');
  const read = async (fault: string) => {
    environment.run = async (argv) => {
      if (fault === argv[1]) throw error;
      return { exit_code: 0, standard_output: '1.0.0', standard_error: '' };
    };
    environment.latest_released_version = async () => {
      if (fault === 'update') throw error;
      if (fault === 'registry') return null;
      return '2.0.0';
    };
    return {
      backend_key: key,
      ...(await probe_card(
        {
          driver_kind: 'codex',
          manifest: codex_manifest,
          read_identity: () => identity('authenticated', 'one'),
          read_catalog: async () => {
            if (fault === 'models') throw error;
            return answer({
              models: fault === 'empty' ? [] : [model({ model_id: 'one' })],
              complete: true,
            });
          },
        },
        { environment, refresh: true, discover_update_advisory: true, now: new Date(0) },
      )),
    };
  };
  const initial = merge_card(await read('none'), null, new Date(0));
  const facts = { driver: null, can_sign_in: false, reports_allowance_usage: false };
  for (const fault of ['--version', 'login', 'models', 'empty', 'update', 'registry']) {
    const saved = merge_card(await read(fault), initial, new Date(1000));
    const card = snapshot_json(saved, null, facts, undefined, saved.backend_key);
    if (fault === 'registry') {
      expect(saved.advisory_failed).toBe(true);
      expect(card.update_advisory).toMatchObject({
        update_available: true,
        detail: expect.stringContaining('check for a new version'),
      });
    }
    expect(card, fault).toMatchObject({
      version: '1.0.0',
      update_advisory: { latest_version: '2.0.0' },
      readiness: {
        selectable: true,
        login: { state: 'signed_in', stale: fault === 'login' },
        models: { stale: ['models', 'empty'].includes(fault) },
      },
    });
    expect(JSON.stringify(card)).not.toContain('/private/token');
    if (card.readiness.models.stale)
      expect(card.readiness.models.last_good_at).toBe(initial.models_good_at);
    if (card.readiness.login.stale)
      expect(card.readiness.login.last_good_at).toBe(initial.login_good_at);
  }
  const empty = await read('empty');
  expect(
    snapshot_json(
      merge_card(empty, null, new Date()),
      null,
      facts,
      undefined,
      merge_card(empty, null, new Date()).backend_key,
    ).readiness,
  ).toMatchObject({
    selectable: false,
    login: { state: 'signed_in' },
    models: { last_good_at: null, reason: expect.any(String) },
  });
  const disabled = snapshot_json(
    initial,
    {
      read_account_usage: () => null,
      read_disabled_models: () => new Set(['one']),
      read_card: () => ({ read_at: null, refresh_failure: null }),
      models_of_account: (card) => card.available_models,
    },
    facts,
    undefined,
    initial.backend_key,
  );
  expect(disabled.readiness).toMatchObject({
    selectable: false,
    login: { state: 'signed_in' },
    models: { reason: null, stale: false },
  });
  expect(disabled.available_models[0]?.enabled).toBe(false);
});
