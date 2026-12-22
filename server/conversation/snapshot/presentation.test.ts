/** Card model faces and effort controls come from the drivers' rules, as the apps drew them. */
import { expect, it } from 'vitest';
import { built_in_driver_of } from '../../drivers/built_in_manifests.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { model } from './catalogs/readers.ts';
import type { BackendModel } from './contracts.ts';
import { snapshot_json } from './presentation.ts';

/** The card's models as the apps read them: id, face and descriptors. */
function card_models(backend_key: string, models: BackendModel[]) {
  const card = snapshot_json(
    {
      backend_key: parse_backend_instance_id(backend_key),
      installed: true,
      executable_path: null,
      version: null,
      identity: null,
      available_models: models,
      reasoning_effort_options: ['low', 'medium', 'high'],
      default_model_id: null,
      default_reasoning_effort: 'medium',
      update_advisory: null,
      diagnoses: [],
      models_complete: true,
    },
    null,
    {
      driver: built_in_driver_of(backend_key) ?? null,
      can_sign_in: false,
      reports_allowance_usage: false,
    },
  );
  return card.available_models.map((entry) => ({
    model_id: entry.model_id,
    resolved_display_name: entry.resolved_display_name,
    option_descriptors: entry.option_descriptors,
  }));
}
// The same model can arrive with a local handle and a distinct provider label.
it('titles a model with a provider ID by its reported name or by that ID, and one without an ID by nothing', () => {
  const rows: [string | null, string | null, string | null][] = [
    ['vendor/custom', 'Ocean 9', 'Ocean 9'],
    ['vendor/custom', null, 'Vendor Custom'],
    [null, 'Ocean 9', null],
  ];
  expect(
    rows.map(([resolved_model_id, display_name]) => {
      const entry = model({ model_id: 'local', display_name, resolved_model_id });
      const title = card_models('claude', [entry])[0]!.resolved_display_name;
      return [resolved_model_id, display_name, title];
    }),
  ).toEqual(rows);
});

it("offers a reasoning select from the model's own efforts, and none for a model without efforts", () => {
  expect(
    card_models('codex', [
      model({ model_id: 'model-with-effort', reasoning_effort_options: ['low', 'high'] }),
      model({ model_id: 'simple-model', reasoning_effort_options: [] }),
    ]).map((entry) => entry.option_descriptors),
  ).toEqual([
    [
      {
        type: 'select',
        id: 'reasoning_effort',
        label: 'Reasoning',
        role: 'reasoning',
        options: [
          { id: 'low', label: 'low' },
          { id: 'high', label: 'high' },
        ],
      },
    ],
    [],
  ]);
  expect(
    card_models('unlisted', [
      model({ model_id: 'vendor/example', reasoning_effort_options: null }),
    ]),
  ).toEqual([{ model_id: 'vendor/example', resolved_display_name: null, option_descriptors: [] }]);
});
