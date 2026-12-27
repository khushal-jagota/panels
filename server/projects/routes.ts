import { home_machine_id } from '../machines/home.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { DEFAULT_LIST_LIMIT } from '../list_reads/configuration.ts';
import {
  checkPage,
  pageFacts,
  parseReadDetail,
  rejectParameters,
  requireFullForOne,
} from '../list_reads/logic/index.ts';
import {
  dictionaryBody,
  integerQuery,
  QueryIntegerError,
  scalarQueries,
} from '../list_reads/http.ts';
import { createProject, listProjects, readProject, updateProject } from './data/index.ts';
import {
  add_project_repository,
  read_project_repositories,
  remove_project_repository,
  update_project_repository,
} from './data/repositories.ts';
import { apply } from '../tickets/core/apply.ts';
import { require_github_account } from '../github/data.ts';
import { bodyString, nullableString } from './logic/index.ts';
import type {
  CreateProjectBody,
  ProjectRepository,
  RepositoryTicketUse,
  UpdateProjectBody,
  UpdateRepositoryBody,
} from './contracts.ts';

function repository_edit(raw: Record<string, unknown>): UpdateRepositoryBody {
  const body: UpdateRepositoryBody = {};
  if ('default_branch' in raw)
    body.default_branch = nullableString(raw.default_branch, 'default_branch');
  if ('ticket_use' in raw) {
    if (raw.ticket_use !== 'every_ticket' && raw.ticket_use !== 'when_needed')
      throw new PlannerError('validation', 'ticket_use must be every_ticket or when_needed');
    body.ticket_use = raw.ticket_use satisfies RepositoryTicketUse;
  }
  return body;
}

function give_to_waiting_tickets(
  tx: TransactionSql,
  project_id: string,
  repository: ProjectRepository,
  now: number,
): void {
  if (repository.ticket_use === 'every_ticket')
    apply(tx, 'project_repository_given', project_id, { repository, now });
}

/** Only a repository that comes from the list of an account names it. */
function named_account(raw: Record<string, unknown>): { github_account_id?: string } {
  return 'github_account_id' in raw
    ? { github_account_id: bodyString(raw, 'github_account_id') }
    : {};
}

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const warm = (repository_url: string) =>
    app.executor_registry
      ?.get(services.database.read(home_machine_id))
      ?.mailbox.warm_repository(repository_url);
  app.get<{ Querystring: { detail?: string; id?: string; limit?: string; offset?: string } }>(
    '/projects',
    async (request, reply) => {
      const q = scalarQueries(request.query);
      let limit: number | undefined, offset: number | undefined;
      const failures: ReturnType<QueryIntegerError['payload']>[] = [];
      for (const key of ['limit', 'offset'] as const) {
        try {
          const value = integerQuery(q[key], key);
          if (key === 'limit') limit = value;
          else offset = value;
        } catch (error) {
          if (error instanceof QueryIntegerError) failures.push(error.payload());
          else throw error;
        }
      }
      if (failures.length) {
        reply.code(422).send({ detail: failures });
        return;
      }
      const level = parseReadDetail(q.detail);
      return services.database.read((sql) => {
        if (q.id !== undefined) {
          requireFullForOne(level);
          rejectParameters('id', { limit, offset });
          return readProject(sql, q.id);
        }
        if (level === 'full') {
          rejectParameters('detail=full', { limit, offset });
          return { projects: listProjects(sql) };
        }
        const page = checkPage({ limit: limit ?? DEFAULT_LIST_LIMIT, offset: offset ?? 0 });
        const rows = sql.all<{ id: string; name: string }>(
          `SELECT id, name FROM projects ORDER BY lower(name), id`,
        );
        const projects = rows.slice(page.offset, page.offset + page.limit).map((row) => ({
          ...row,
          repository_urls: read_project_repositories(sql, row.id).map(
            (item) => item.repository_url,
          ),
        }));
        return { projects, page: pageFacts(rows.length, projects.length, page) };
      });
    },
  );
  app.post('/projects', async (request, reply) => {
    const raw = request.body;
    if (!dictionaryBody(raw, reply)) return;
    const body: CreateProjectBody = {
      name: bodyString(raw, 'name'),
      summary: bodyString(raw, 'summary'),
      ...named_account(raw),
    };
    if ('folder_path' in raw) body.folder_path = nullableString(raw.folder_path, 'folder_path');
    if ('repository_url' in raw)
      body.repository_url = nullableString(raw.repository_url, 'repository_url');
    if ('default_branch' in raw)
      body.default_branch = nullableString(raw.default_branch, 'default_branch');
    const project = services.database.write((tx) => {
      require_github_account(tx, body.github_account_id);
      return createProject(tx, body, services.clock.nowUnix());
    });
    if (project.repository_url) warm(project.repository_url);
    return project;
  });
  app.patch<{ Params: { project_id: string } }>('/projects/:project_id', async (request, reply) => {
    const raw = request.body;
    if (!dictionaryBody(raw, reply)) return;
    const body: UpdateProjectBody = named_account(raw);
    if ('name' in raw) body.name = bodyString(raw, 'name');
    if ('summary' in raw) body.summary = bodyString(raw, 'summary');
    if ('folder_path' in raw) body.folder_path = nullableString(raw.folder_path, 'folder_path');
    if ('repository_url' in raw)
      body.repository_url = nullableString(raw.repository_url, 'repository_url');
    if ('default_branch' in raw)
      body.default_branch = nullableString(raw.default_branch, 'default_branch');
    if (!Object.keys(body).length)
      throw new PlannerError('validation', 'no project fields to update');
    const { project, changed } = services.database.write((tx) => {
      require_github_account(tx, body.github_account_id);
      const previous = body.repository_url
        ? readProject(tx, request.params.project_id).repository_url
        : null;
      const project = updateProject(tx, request.params.project_id, body, services.clock.nowUnix());
      return {
        project,
        changed: Boolean(body.repository_url) && previous !== project.repository_url,
      };
    });
    if (changed && project.repository_url) warm(project.repository_url);
    return project;
  });
  app.post<{ Params: { project_id: string } }>(
    '/projects/:project_id/repositories',
    async (request, reply) => {
      const raw = request.body;
      if (!dictionaryBody(raw, reply)) return;
      const body = {
        ...repository_edit(raw),
        ...named_account(raw),
        repository_url: bodyString(raw, 'repository_url'),
      };
      const project = services.database.write((tx) => {
        const { id } = readProject(tx, request.params.project_id);
        require_github_account(tx, body.github_account_id);
        const now = services.clock.nowUnix();
        give_to_waiting_tickets(tx, id, add_project_repository(tx, id, body, now), now);
        return readProject(tx, id);
      });
      warm(project.repositories.at(-1)!.repository_url);
      return project;
    },
  );
  app.patch<{ Params: { project_id: string; repository_id: string } }>(
    '/projects/:project_id/repositories/:repository_id',
    async (request, reply) => {
      const raw = request.body;
      if (!dictionaryBody(raw, reply)) return;
      const { project_id, repository_id } = request.params;
      return services.database.write((tx) => {
        const before = readProject(tx, project_id).repositories;
        const repository = update_project_repository(
          tx,
          project_id,
          repository_id,
          repository_edit(raw),
        );
        if (before.find(({ id }) => id === repository_id)!.ticket_use !== repository.ticket_use)
          give_to_waiting_tickets(tx, project_id, repository, services.clock.nowUnix());
        return readProject(tx, project_id);
      });
    },
  );
  app.delete<{ Params: { project_id: string; repository_id: string } }>(
    '/projects/:project_id/repositories/:repository_id',
    async (request) => {
      const { project_id, repository_id } = request.params;
      return services.database.write((tx) => {
        const now = services.clock.nowUnix();
        const { name } = remove_project_repository(tx, project_id, repository_id, now);
        apply(tx, 'project_repository_taken', project_id, { name, now });
        return readProject(tx, project_id);
      });
    },
  );
};
