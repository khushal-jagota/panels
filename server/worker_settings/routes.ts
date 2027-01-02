import { read_answer } from '../database_readers/index.ts';
import { discover_model } from '../conversation/backend_state.ts';
import { require_conversation_backend_key } from '../conversation/contracts.ts';
import { home_machine_id } from '../machines/home.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import { dirname, resolve } from 'node:path';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { dictionaryBody, scalarQueries } from '../list_reads/http.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import {
  definition_from_json,
  definition_to_json,
  read_definition,
} from '../worker_types/store.ts';
import * as skills from '../skills/service.ts';
import { stale_references } from '../skills/staleness.ts';
import * as service from './service.ts';
import { set_chief_avatar } from '../managers/avatars.ts';
import { parse_avatar_choice, parse_colour } from '../managers/logic/avatar_choice.ts';
import type { WaitingGuidance } from '../shared/workflow.ts';

type GuidanceLock = Parameters<typeof service.change_guidance_lock>[2];
const LOCK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['stage', 'locked'],
  properties: {
    stage: { type: 'string' },
    /** The words of one question. Absent for the paragraph. */
    question: { type: 'string', minLength: 1 },
    locked: { type: 'boolean' },
  },
} as const;
const USE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['read'],
  properties: { read: { type: 'object' } },
} as const;
const BACK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['stage', 'version'],
  properties: { stage: { type: 'string' }, version: { type: 'integer', minimum: 1 } },
} as const;
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database, clock } = services;
  const options = () => ({
    now: clock.nowUnix(),
    database_parent: dirname(resolve(services.config.db_path)),
  });
  app.get('/workers', () => database.read(service.read_worker_roster));
  app.get('/skills/stale', () =>
    database.read((sql) => {
      const references = stale_references(sql);
      return {
        stale_references: references,
        skill_names: [...new Set(references.map((reference) => reference.skill_name))].sort(),
      };
    }),
  );
  async function skill_view(request: FastifyRequest, reply: FastifyReply, name?: string) {
    const { conversationId } = services.identity(request);
    const gone = new AbortController();
    reply.raw.once('close', () => gone.abort());
    const body = await read_answer(
      services,
      'skills',
      { conversationId, name },
      name === undefined ? 'long' : 'short',
      gone.signal,
    );
    return reply.type('application/json; charset=utf-8').send(body);
  }
  app.get('/skills', (request, reply) => skill_view(request, reply));
  app.post('/skills/apply', (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    return { skills: skills.apply_skills(database, request.body, options()) };
  });
  app.get<{ Params: { skill_name: string } }>('/skills/:skill_name', (request, reply) =>
    skill_view(request, reply, request.params.skill_name),
  );
  app.patch<{ Params: { skill_name: string } }>('/skills/:skill_name', (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    return skills.save_skill(database, request.params.skill_name, request.body, options());
  });
  app.delete<{ Params: { skill_name: string } }>('/skills/:skill_name', (request) => {
    skills.delete_skill(database, request.params.skill_name, options());
    return { name: request.params.skill_name, deleted: true };
  });
  app.put<{ Params: { skill_name: string } }>('/skills/:skill_name/files', (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    return {
      name: request.params.skill_name,
      path: skills.write_skill_file(database, request.params.skill_name, request.body, options()),
    };
  });

  const recap = (body: Record<string, unknown>) =>
    service.update_chief_recap(database, body, clock.nowUnix());
  const avatar = (body: Record<string, unknown>) => {
    if (!('avatar' in body) || Object.keys(body).some((key) => !['avatar', 'colour'].includes(key)))
      throw new PlannerError('validation', 'Set an avatar for The Boss. A color is optional.');
    const colour = 'colour' in body ? parse_colour(body.colour) : undefined;
    const avatar = parse_avatar_choice(body.avatar);
    return database.write((tx) => set_chief_avatar(tx, avatar, colour, services.clock.nowUnix()));
  };

  app.patch('/managers/chief', (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    return 'recap' in request.body ? recap(request.body) : avatar(request.body);
  });
  app.get('/managers/chief/settings', () => database.read(service.read_chief_settings));
  app.put('/managers/chief/launch-defaults', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const { edited_from, ...raw } = request.body;
    const next = database.read((sql) => service.resolve_chief_launch_defaults(sql, raw));
    await discover_model(
      database,
      database.read((sql) => agent_machine_id(sql, { kind: 'chief' })),
      require_conversation_backend_key(next.employee_backend),
      next.employee_launch_model,
      next.employee_account_id,
    );
    return service.update_chief_launch_defaults(database, raw, edited_from);
  });
  for (const method of ['PUT', 'PATCH'] as const) {
    app.route({
      method,
      url: '/managers/chief/skill',
      handler: (request, reply) => {
        if (!dictionaryBody(request.body, reply)) return;
        return service.save_chief_skill(database, request.body, options());
      },
    });
  }
  for (const method of ['PUT', 'PATCH'] as const) {
    app.route<{ Params: { worker_type: string } }>({
      method,
      url: '/workers/:worker_type/skill',
      handler: (request, reply) => {
        if (!dictionaryBody(request.body, reply)) return;
        return service.save_specialist_skill(
          database,
          request.params.worker_type,
          request.body,
          options(),
        );
      },
    });
  }
  app.put<{ Params: { worker_type: string } }>(
    '/workers/:worker_type/launch-defaults',
    async (request, reply) => {
      if (!dictionaryBody(request.body, reply)) return;
      const { edited_from, ...raw } = request.body;
      const next = service.validate_launch_defaults(raw);
      await discover_model(
        database,
        database.read(home_machine_id),
        require_conversation_backend_key(next.employee_backend),
        next.employee_launch_model,
        // Short read: Only the accounts of one program.
        database.read((sql) =>
          service.worker_account(sql, next.employee_backend, next.employee_account_id),
        ),
      );
      return service.update_worker_launch_defaults(
        database,
        request.params.worker_type,
        request.body,
        clock.nowUnix(),
      );
    },
  );
  app.get<{ Params: { worker_type: string } }>('/workers/:worker_type', (request) =>
    database.read((sql) =>
      service.read_worker_management_detail(
        sql,
        configured_worker_type_registry(),
        request.params.worker_type,
      ),
    ),
  );
  app.get<{ Params: { worker_type: string } }>('/worker-types/:worker_type', (request) =>
    database.read((sql) =>
      JSON.parse(definition_to_json(read_definition(sql, request.params.worker_type))),
    ),
  );
  app.post('/worker-types', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const { skill = null, edited_from = null, ...record } = request.body;
    const definition = definition_from_json(JSON.stringify(record), false);
    if (edited_from !== null && (typeof edited_from !== 'object' || Array.isArray(edited_from)))
      throw new PlannerError('validation', 'edited_from must be a Worker type record', {});
    if (skill !== null && (typeof skill !== 'object' || Array.isArray(skill)))
      throw new PlannerError('validation', 'skill must be an object', {});
    const profile = definition.worker_profile;
    await discover_model(
      database,
      database.read(home_machine_id),
      require_conversation_backend_key(profile.default_backend),
      profile.default_model,
      // Short read: Only the accounts of one program.
      database.read((sql) =>
        service.worker_account(sql, profile.default_backend, profile.default_account_id),
      ),
    );
    const saved = service.save_worker_type_definition(
      database,
      definition,
      skill as Record<string, unknown> | null,
      {
        ...options(),
        author: services.identity(request).principal,
        change: { by: services.identity(request).principal },
      },
      edited_from === null ? null : definition_from_json(JSON.stringify(edited_from)),
    );
    return JSON.parse(definition_to_json(saved));
  });
  // An agent can improve a type, but it does not open a lock or say yes for the User.
  const only_the_user = (request: FastifyRequest) => {
    if (services.identity(request).principal.kind !== 'owner')
      throw new PlannerError('agent_forbidden', 'Only the User can change this');
  };
  const learning = (worker_type: string) =>
    database.read((sql) => service.read_worker_type_learning(sql, worker_type));
  app.get<{ Params: { worker_type: string } }>('/worker-types/:worker_type/learning', (request) =>
    learning(request.params.worker_type),
  );
  app.put<{ Params: { worker_type: string }; Body: GuidanceLock }>(
    '/worker-types/:worker_type/learning/lock',
    { schema: { body: LOCK_SCHEMA } },
    (request) => {
      only_the_user(request);
      const { worker_type } = request.params;
      service.change_guidance_lock(database, worker_type, request.body);
      return learning(worker_type);
    },
  );
  app.post<{
    Params: { worker_type: string };
    Body: { read: Readonly<Record<string, WaitingGuidance>> };
  }>('/worker-types/:worker_type/learning/use', { schema: { body: USE_SCHEMA } }, (request) => {
    only_the_user(request);
    const { worker_type } = request.params;
    service.use_learned_guidance(database, worker_type, request.body.read, options());
    return learning(worker_type);
  });
  app.post<{ Params: { worker_type: string }; Body: { stage: string; version: number } }>(
    '/worker-types/:worker_type/learning/back',
    { schema: { body: BACK_SCHEMA } },
    (request) => {
      only_the_user(request);
      const { worker_type } = request.params;
      const by = services.identity(request).principal;
      service.go_back_to_version(database, worker_type, request.body, { ...options(), by });
      return learning(worker_type);
    },
  );
  app.delete<{ Params: { worker_type: string } }>('/worker-types/:worker_type', (request) => {
    service.delete_worker_type_definition(database, request.params.worker_type);
    return { worker_type: request.params.worker_type, deleted: true };
  });
  app.get<{ Querystring: { supported?: string } }>('/worker-types', (request, reply) => {
    const { supported } = scalarQueries(request.query);
    if (
      supported !== undefined &&
      !['1', 'true', 'on', 'yes', '0', 'false', 'off', 'no'].includes(supported.toLowerCase())
    )
      return reply.code(422).send({
        detail: [
          {
            type: 'bool_parsing',
            loc: ['query', 'supported'],
            msg: 'Input should be a valid boolean, unable to interpret input',
            input: supported,
          },
        ],
      });
    const registry = configured_worker_type_registry();
    const names =
      supported && ['1', 'true', 'on', 'yes'].includes(supported.toLowerCase())
        ? registry.supported_worker_types()
        : registry.registered_worker_types();
    return { worker_types: names.map((name) => registry.manifest(name)) };
  });
  app.get<{ Params: { worker_type: string } }>(
    '/worker-types/:worker_type/manifest',
    (request) => ({
      worker_types: [configured_worker_type_registry().manifest(request.params.worker_type)],
    }),
  );
};
