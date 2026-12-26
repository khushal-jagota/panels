import { is_record } from '../../core/records.ts';
import type { HomeKey } from './home_key.ts';

/** One key for each agent that takes it. All of them name a model `openai/<id>`. */
export const openai_key: HomeKey = {
  company: 'OpenAI',
  page: 'https://platform.openai.com/api-keys',
  pays: 'use',
  environment_name: 'OPENAI_API_KEY',
  shared_as: 'openai',
  test: { address: 'https://api.openai.com/v1/models', refused: [{ status: 401 }] },
  // The list also has models for speech, pictures and search, and one copy for each date.
  models: (answer) =>
    (is_record(answer) && Array.isArray(answer.data) ? answer.data : [])
      .filter(
        (model: unknown): model is { id: string; created: number } =>
          is_record(model) &&
          typeof model.id === 'string' &&
          /^gpt-[5-9]/.test(model.id) &&
          !/audio|chat|image|realtime|search|transcribe|tts|-\d{4}-\d\d-\d\d$/.test(model.id),
      )
      .sort((one, other) => other.created - one.created)
      .map(({ id }) => ({
        model_id: `openai/${id}`,
        display_name: id,
        reasoning_effort_options: [],
        default_reasoning_effort: null,
      })),
};
