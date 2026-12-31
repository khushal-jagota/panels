import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { list_machines } from '../machines/data.ts';
import { saved_skill, edit_personal_skill, remove_personal_skill } from './personal.ts';
import { read_answer } from '../database_readers/index.ts';
import type { DiscoveryRequest } from './personal_contracts.ts';
import { github_archive, type SkillGitHub } from './github_import.ts';
import { RequestWorker } from '../core/request_worker.ts';
import type { ImportRequest, ImportReply } from './import_worker.ts';
import { field } from './import_skill.ts';

export function personal_skill_routes(
  executor:
    | (Pick<HomeExecutorRegistry, 'ask_discovery'> &
        Partial<Pick<HomeExecutorRegistry, 'skill_status' | 'has_skill_issues'>>)
    | null
    | undefined,
  github?: SkillGitHub,
  changed?: () => void,
): FastifyPluginAsync<AreaServices> {
  return async (app, { database, identity, readers, config }) => {
    const worker = new RequestWorker<ImportRequest, ImportReply>(
      new URL('./import_worker.ts', import.meta.url),
      { workerData: config.db_path },
    );
    app.addHook('onClose', () => worker.stop());
    async function run(request: ImportRequest) {
      const saving = request.action === 'copy' || request.action === 'add';
      // Run the request's write admission on its original connection before delegation.
      if (saving) database.write(() => {});
      const parts =
        request.action === 'copy'
          ? request.result.parts
          : request.action === 'preview' && request.upload
            ? [request.upload]
            : [];
      const transfer = (parts ?? []).flatMap((part) =>
        part.buffer instanceof ArrayBuffer && part.byteLength === part.buffer.byteLength
          ? [part.buffer]
          : [],
      );
      try {
        const reply = await worker.ask(request, transfer);
        if ('saved' in reply) changed?.();
        return reply;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'revision_conflict' || code === 'validation')
          throw new PlannerError(code, (error as Error).message);
        throw error;
      }
    }
    app.addHook('preHandler', async (request) => {
      require_user_rights(
        { identity },
        request,
        'Only the User or The Boss can read or copy personal skills.',
      );
    });
    const ask = async (machine_id: string, request: DiscoveryRequest) => {
      try {
        return await executor?.ask_discovery(machine_id, request, 10, true);
      } catch {
        return null;
      }
    };
    app.get<{ Params: { name: string }; Querystring: { revision: string } }>(
      '/personal-skills/saved/:name',
      async (request) => {
        const revision = field(request.query, 'revision');
        // Short read: Only the selected instructions and paths are needed, without supporting files.
        return database.read((sql) => saved_skill(sql, request.params.name, revision));
      },
    );
    app.get('/personal-skills/delivery', async () =>
      (
        await Promise.all(
          // Short read: Only the names of computers and their current delivery state.
          database.read(list_machines).map(async ({ machine_id, name }) => {
            const message = executor?.skill_status?.(machine_id);
            if (message) return [{ name, message }];
            if (!executor?.has_skill_issues?.(machine_id)) return [];
            const issues = await ask(machine_id, { operation: 'issues' });
            return [
              {
                name,
                message:
                  issues?.error || 'Some skills could not be installed. Reconnect for details.',
              },
            ];
          }),
        )
      ).flat(),
    );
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
        if (!result || (!result.text && !result.parts))
          throw new PlannerError(
            'validation',
            result?.error ?? machine.name + ' did not answer. Try again.',
          );
        if (operation === 'preview') return { text: result.text };
        const reply = await run({
          action: 'copy',
          result,
          computer: machine.name,
          machine_id,
          revision,
          replace_revision: is_record(body) ? body.replace_revision : undefined,
        });
        if ('saved' in reply) return reply.saved[0];
      });
    }
    app.addContentTypeParser('application/zip', { parseAs: 'buffer' }, (_request, body, done) =>
      done(null, body),
    );
    app.post('/personal-skills/import', async (request) => {
      const id = randomUUID();
      const upload = Buffer.isBuffer(request.body) ? request.body : undefined;
      const body = upload ? { filename: field(request.query, 'filename') } : request.body;
      const cleanup = new AsyncDisposableStack();
      try {
        const archive =
          is_record(body) && typeof body.link === 'string'
            ? await github_archive(github, body.link, cleanup)
            : undefined;
        return { id, ...(await run({ action: 'preview', id, body, upload, archive })) };
      } catch (error) {
        if (error instanceof PlannerError) throw error;
        throw new PlannerError('validation', 'Cannot open this skill. Check the file or link.');
      } finally {
        await cleanup.disposeAsync();
      }
    });
    app.put<{ Params: { id: string } }>('/personal-skills/import/:id', async ({ params }) =>
      run({ action: 'refresh', id: params.id }),
    );
    app.delete<{ Params: { id: string } }>('/personal-skills/import/:id', async ({ params }) =>
      run({ action: 'discard', id: params.id }),
    );
    app.post('/personal-skills/add', async ({ body }) => {
      const id = is_record(body) && body.source !== 'write' ? field(body, 'review') : '';
      const reply = await run({ action: 'add', id, body });
      if ('saved' in reply) return reply.saved;
    });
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
