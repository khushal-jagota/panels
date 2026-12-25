import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { AgentAnswerRefused, type AgentQuestion } from '../../drivers/core/question.ts';
import { MemoryAgents, type MemoryAgentsOptions } from './agents.ts';

const key = parse_backend_instance_id;
/** Invented agents, each with its list of models. An agent with no answer is at its limit. */
function agents(
  question_folder: string,
  lists: Record<string, { models: string[]; answers?: boolean; signed_out?: boolean }>,
) {
  const asked: [string, string][] = [];
  const manifest = { memory: { small_model_family: 'tiny', middle_model_family: 'large' } };
  const memory = new MemoryAgents({
    backend_ids: Object.keys(lists).map(key),
    driver_of: (name: string) => ({ client: { label: name.toUpperCase() }, manifest }),
    snapshot: async (name: string) => ({
      backend_key: name,
      installed: true,
      identity: { status: lists[name]!.signed_out ? 'unauthenticated' : 'authenticated' },
      available_models: lists[name]!.models.map((model_id) => ({ model_id })),
    }),
    machine: async () => ({
      drivers: Object.keys(lists).map((name) => ({
        instance_id: name,
        manifest,
        host: {},
        executor: {
          answer_question: async (_host: unknown, { model }: AgentQuestion) => {
            asked.push([name, model]);
            if (!lists[name]!.answers) throw new AgentAnswerRefused('usage_limit', 'limit');
            return { text: `from ${name}`, input_tokens: 1, output_tokens: 1 };
          },
        },
      })),
    }),
    question_folder,
  } as unknown as MemoryAgentsOptions);
  return { memory, asked };
}

// Risk: a question goes to the wrong one of two agents, or its limit counts for the other one.
// Risk: the setup names the wrong agent when one does not answer.
test('each of two agents answers for its own model, also when both models have one name', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'memory-agents-'));
  const { memory, asked } = agents(folder, {
    first: { models: ['shared-1'], answers: true },
    second: { models: ['shared-1'], signed_out: true },
    third: { models: ['other-1'] },
  });
  try {
    const { models, problem } = await memory.models({
      small: { backend_key: key('first'), model_id: 'shared-1' },
      middle: { backend_key: key('second'), model_id: 'shared-1' },
    });
    expect(problem).toEqual({ kind: 'signed_out', agent_label: 'SECOND' });
    const { address, key: pass } = await memory.start();
    const ask = async (model: string, authorization = `Bearer ${pass}`) => {
      const response = await fetch(`${address}/chat/completions`, {
        method: 'POST',
        headers: { authorization },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Hello' }] }),
      });
      return { status: response.status, body: await response.json() };
    };
    const small = await ask(models!.small.name);
    expect(small.body.choices[0].message.content).toBe('from first');
    expect((await ask(models!.middle.name)).status).toBe(429);
    expect((await ask(models!.small.name, 'Bearer false')).status).toBe(403);
    expect(asked).toEqual([
      ['first', 'shared-1'],
      ['second', 'shared-1'],
    ]);
    const checked = (middle: string, model_id: string) =>
      memory.check({
        small: { backend_key: key('first'), model_id: 'shared-1' },
        middle: { backend_key: key(middle), model_id },
      });
    expect(await checked('first', 'shared-1')).toBe(null);
    expect(await checked('third', 'other-1')).toEqual({
      kind: 'did_not_answer',
      agent_label: 'THIRD',
    });
  } finally {
    await memory.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

// Risk: the date of an old build counts as a version, so a new model never takes over.
test('the newest model of a family is found by its version and not by its date', async () => {
  const { memory } = agents('', {
    first: { models: ['tiny-5-20260901', 'tiny-5-5', 'tiny-4-9', 'large-10', 'large-9-5'] },
  });
  expect(await memory.options()).toMatchObject([
    { newest_small_model: 'tiny-5-5', newest_middle_model: 'large-10' },
  ]);
});
