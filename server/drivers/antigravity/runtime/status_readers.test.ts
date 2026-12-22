import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NewSessionResponse, SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import { expect, test } from 'vitest';
import { RecordingBackendProbeEnvironment } from '../../../conversation/snapshot/recording_environment.ts';
import type { AntigravityCatalogRead } from './contracts.ts';
import { create_antigravity_status } from './status.ts';
import { antigravity_catalog, select_option, select_values } from './status_readers.ts';

/** agy 1.5.10's own `session/new` result, recorded on the VPS. */
const recorded = JSON.parse(
  readFileSync(new URL('./testing/agy_1.5.10_session_new.json', import.meta.url), 'utf8'),
) as NewSessionResponse;
const initial = recorded.configOptions!;
/** The config options with the thinking levels agy reports once a model is selected. */
const selecting = (levels: readonly string[] | null): readonly SessionConfigOption[] =>
  initial.flatMap((option) => {
    if (option.category !== 'thought_level') return [option];
    if (levels === null) return [];
    return [{ ...option, options: levels.map((value) => ({ value, name: value })) }];
  });

// Risk: the card offers a model a level agy refuses for it, or hides one it accepts. Levels come
// per model from the option agy reports after selection.
test('each model offers the thinking levels agy reports for it, and the card defaults are agy’s', () => {
  const menu = select_option(initial, 'model')!;
  const entries = select_values(menu);
  const three = ['low', 'medium', 'high'];
  const others = entries.filter((entry) => entry.value !== menu.currentValue);
  const levels = (id: string) =>
    id === others[0]!.value ? [...three, 'xhigh'] : id === others.at(-1)!.value ? null : three;
  const after_selecting = new Map(others.map(({ value }) => [value, selecting(levels(value))]));
  const catalog = antigravity_catalog(initial, after_selecting)!;
  expect(
    catalog.models.map((m) => [m.model_id, m.display_name, m.reasoning_effort_options]),
  ).toEqual(entries.map(({ value, name }) => [value, name, levels(value)]));
  expect(catalog.reasoning_effort_options).toEqual(['low', 'medium', 'high', 'xhigh']);
  expect(catalog.default_model_id).toBe(menu.currentValue);
  expect(catalog.default_reasoning_effort).toBe('medium');
  expect(catalog.complete).toBe(true);
  // A model whose selection agy refused has unknown levels, so the list is not complete.
  after_selecting.delete(others[0]!.value);
  const partial = antigravity_catalog(initial, after_selecting)!;
  expect(
    partial.models.find((m) => m.model_id === others[0]!.value)!.reasoning_effort_options,
  ).toBeNull();
  expect(partial.complete).toBe(false);
});

// Risk: agy has no identity command, so a card without a catalog-derived identity never offers
// the sign-in the web gates on `identity.status === 'unauthenticated'`. Usage merges a signed-in
// account by its email, which only agy's ACP log names; the card must carry it.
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
    initial,
    after_selecting: new Map(),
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
