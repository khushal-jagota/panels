import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { list_machines } from '../machines/data.ts';
import { copy_skill, edit_personal_skill, remove_personal_skill } from './personal.ts';
import { read_answer } from '../database_readers/index.ts';
import type { DiscoveryRequest } from './personal_contracts.ts';
import type { SkillGitHub } from './github_import.ts';
import { add_skills, field, preview_import } from './import_skill.ts';

export function personal_skill_routes(
  executor: Pick<HomeExecutorRegistry, 'ask_discovery'> | null | undefined,
  github?: SkillGitHub,
): FastifyPluginAsync<AreaServices> {
  return async (app, { database, identity, readers }) => {
    app.addHook('preHandler', async (request) => {
      if (identity(request).principal.kind !== 'owner')
        throw new PlannerError(
          'agent_forbidden',
          'Only the person in Settings can read or copy personal skills.',
        );
    });
    const ask = async (machine_id: string, request: DiscoveryRequest) => {
      try {
        return await executor?.ask_discovery(machine_id, request, 10);
      } catch {
        return null;
      }
    };
    app.get<{ Querystring: { machine_id?: string } }>(
      '/personal-skills',
      async (request, reply) => {
        // Short read: Only machine identities are needed to dispatch the lookups.
        const machines = database
          .read(list_machines)
          .filter(
            (machine) =>
              !request.query.machine_id || machine.machine_id === request.query.machine_id,
          );
        const results = await Promise.all(
          machines.map(({ machine_id }) => ask(machine_id, { operation: 'list' })),
        );
        const input = machines.map(({ machine_id, name: computer }, index) => ({
          machine_id,
          computer,
          skills: results[index]?.skills,
        }));
        const answer = await read_answer({ database, readers }, 'personal_skills', input, 'long');
        return reply.type('application/json; charset=utf-8').send(answer);
      },
    );
    for (const operation of ['preview', 'copy'] as const) {
      app.post('/personal-skills/' + operation, async (request) => {
        const body = request.body;
        const machine_id = field(body, 'machine_id'),
          id = field(body, 'id'),
          revision = field(body, 'revision');
        // Short read: Only the names and identities of registered computers are needed.
        const machine = database.read(list_machines).find((item) => item.machine_id === machine_id);
        if (!machine) throw new PlannerError('not_found', 'This computer is no longer available.');
        const result = await ask(machine_id, { operation, id, revision });
        if (!result?.text)
          throw new PlannerError(
            'validation',
            result?.error ?? machine.name + ' did not answer. Try again.',
          );
        const { text, files } = result;
        if (operation === 'preview') return { text };
        if (!files)
          throw new PlannerError('validation', 'This skill did not arrive in full. Try again.');
        return database.write((tx) =>
          copy_skill(
            tx,
            { computer: machine.name, machine_id, shared_folder: result.shared_folder },
            text,
            files,
            revision,
            is_record(body) ? body.replace_revision : undefined,
          ),
        );
      });
    }
    app.post('/personal-skills/import', async (request) =>
      preview_import(database, github, request.body),
    );
    app.post('/personal-skills/add', async (request) =>
      database.write((tx) => add_skills(tx, request.body)),
    );
    app.patch<{ Params: { name: string } }>('/personal-skills/:name', async (request) =>
      database.write((tx) =>
        edit_personal_skill(
          tx,
          request.params.name,
          field(request.body, 'revision'),
          field(request.body, 'description'),
          field(request.body, 'body'),
        ),
      ),
    );
    app.delete<{ Params: { name: string } }>('/personal-skills/:name', async (request) =>
      database.write((tx) =>
        remove_personal_skill(tx, request.params.name, field(request.body, 'revision')),
      ),
    );
  };
}
