import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import type { MemoryRuntime } from './composition.ts';
import {
  NIGHT_INTERVALS,
  type MemoryAgentOption,
  type MemoryChoices,
  type MemoryProblem,
  type NightInterval,
} from './contracts.ts';
import { models_of } from './logic/models.ts';

const CHOICES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'enabled',
    'only_my_taste',
    'backend_key',
    'small_model',
    'middle_model',
    'days_between_nights',
    'time_zone',
  ],
  properties: {
    enabled: { type: 'boolean' },
    only_my_taste: { type: 'boolean' },
    backend_key: { type: 'string' },
    small_model: { type: ['string', 'null'] },
    middle_model: { type: ['string', 'null'] },
    days_between_nights: { type: 'integer', enum: [...NIGHT_INTERVALS] },
    time_zone: { type: 'string', minLength: 1 },
    /** Absent keeps the saved key. Null removes it. */
    search_key: { type: ['string', 'null'], minLength: 1 },
  },
} as const;
type ChoicesBody = Omit<MemoryChoices, 'backend_key'> & {
  readonly backend_key: string;
  readonly days_between_nights: NightInterval;
  readonly search_key?: string | null;
};

export function create_memory_routes(runtime: MemoryRuntime): FastifyPluginAsync<AreaServices> {
  const { service } = runtime;
  return async (app, services) => {
    const only_the_user = (request: FastifyRequest) => {
      const caller = services.identity(request).principal;
      if (caller.kind !== 'owner')
        throw new PlannerError('agent_forbidden', 'Only the User can change the memory', {
          principal_kind: caller.kind,
        });
    };
    const problem = (agents: readonly MemoryAgentOption[]): MemoryProblem | null => {
      const { choices } = service;
      if (!service.available || !choices?.enabled) return service.problem;
      const agent = agents.find(({ backend_key }) => backend_key === choices.backend_key);
      if (agent?.signed_out) return { kind: 'signed_out', agent_label: agent.label };
      return models_of(choices, agent) === null ? { kind: 'no_model' } : service.problem;
    };
    const view = async () => {
      const agents = service.available ? await runtime.agents() : [];
      const { choices, state } = service;
      return {
        available: service.available,
        choices,
        search_key_saved: Boolean(state?.search_key),
        activity: service.activity,
        night_runs: service.night_runs,
        next_night: choices?.enabled ? (state?.next_night ?? null) : null,
        last_night: state?.last_night ?? null,
        problem: problem(agents),
        agents,
      };
    };
    app.get('/memory', view);
    app.get('/memory/tokens', async () => ({ tokens: await service.tokens() }));
    app.put('/memory', { schema: { body: CHOICES_SCHEMA } }, async (request) => {
      only_the_user(request);
      const { search_key, ...wanted } = request.body as ChoicesBody;
      const saved = service.choices;
      // An agent that is gone must not keep the person from turning the memory off.
      if (
        saved?.backend_key === wanted.backend_key &&
        saved.small_model === wanted.small_model &&
        saved.middle_model === wanted.middle_model
      )
        service.change({ ...wanted, backend_key: saved.backend_key }, search_key);
      else {
        const agent = (await runtime.agents()).find(
          (item) => item.backend_key === wanted.backend_key,
        );
        if (agent === undefined)
          throw new PlannerError('invalid', 'This agent is not on the home machine');
        if (models_of(wanted, agent) === null)
          throw new PlannerError('invalid', `Choose two models of ${agent.label}`);
        service.change({ ...wanted, backend_key: agent.backend_key }, search_key);
      }
      return view();
    });
    app.post('/memory/try-again', async (request) => {
      only_the_user(request);
      service.try_again();
      return view();
    });
    app.get('/memory/commands', async () => ({ commands: await service.commands() }));
    app.post('/memory/commands/:name', async (request) => {
      const { name } = request.params as { name: string };
      return service.use(name, request.body ?? {});
    });
  };
}
