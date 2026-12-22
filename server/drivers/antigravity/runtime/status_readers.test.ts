import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { RecordingBackendProbeEnvironment } from '../../../conversation/snapshot/recording_environment.ts';
import { answer, model } from '../../../conversation/snapshot/catalogs/readers.ts';
import type { AntigravityCatalogRead } from './contracts.ts';
import { create_antigravity_status } from './status.ts';

// Risk: agy has no identity command, so a card without a catalog-derived identity never offers
// the sign-in the web gates on.
test('the card’s sign-in state comes from whether agy opened a catalog session', async () => {
  const environment = new RecordingBackendProbeEnvironment();
  environment.executables.set('agy', '/synthetic/agy');
  const folder = mkdtempSync(join(tmpdir(), 'agy-login-'));
  const log_directory = join(folder, 'log');
  mkdirSync(log_directory);
  writeFileSync(
    join(log_directory, 'acp-server-20261126_211159-1.log'),
    'OAuth: authenticated successfully as owner@example.com\n',
  );
  const card = async (read: () => Promise<AntigravityCatalogRead>) =>
    create_antigravity_status({ catalog: read, log_directory }).probe({
      environment,
      refresh: true,
      discover_update_advisory: false,
      now: new Date(0),
    });
  expect((await card(async () => ({ signed_in: false }))).identity?.status).toBe('unauthenticated');
  const signed_in = await card(async () => ({
    signed_in: true,
    models: answer({ models: [model({ model_id: 'synthetic' })], complete: true }),
  }));
  expect(signed_in.identity?.status).toBe('authenticated');
  expect(signed_in.identity?.account_label).toBe('owner@example.com');
  expect(
    (
      await card(async () => {
        throw new Error('agy did not answer');
      })
    ).identity?.status,
  ).toBe('unknown');
  rmSync(folder, { recursive: true, force: true });
});
