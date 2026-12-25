import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { is_record } from '../core/records.ts';
import { selected_machine } from '../conversation/snapshot/routes.ts';
import type { MachineBackendControls } from '../executor/backend_control_relay.ts';
import type { BackendRequest } from '../executor/wire.generated.ts';
import type { HomeGitHubAccess } from './access.ts';
import type { CheckWaits } from './check_waits/index.ts';
import { GITHUB_CONTROL_KEY } from './contracts.ts';
import type { AccountRepository } from './contracts.ts';
import { create_chosen_projects, create_project_together, with_projects } from './projects.ts';

export interface GitHubRouteOptions {
  readonly machine_controls: (machine_id: string) => MachineBackendControls | null;
  /** Null without the conversation system, as in some tests. */
  readonly access: Pick<HomeGitHubAccess, 'repositories'> | null;
  readonly check_waits: Pick<CheckWaits, 'wait'> | null;
}
function chosen(body: unknown): Omit<AccountRepository, 'account'>[] {
  const repositories = is_record(body) ? body.repositories : undefined;
  if (!Array.isArray(repositories))
    throw new PlannerError('validation', 'repositories must be a list.');
  return repositories.map((item: unknown) => {
    if (
      !is_record(item) ||
      typeof item.full_name !== 'string' ||
      typeof item.default_branch !== 'string' ||
      typeof item.account_id !== 'string'
    )
      throw new PlannerError(
        'validation',
        'Each repository needs full_name, default_branch and account_id.',
      );
    const { full_name, default_branch, account_id } = item;
    return { full_name, default_branch, account_id };
  });
}
export function create_github_routes({
  machine_controls,
  access,
  check_waits,
}: GitHubRouteOptions): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    async function ask(query: unknown, operation: BackendRequest['operation']) {
      const controls = machine_controls(selected_machine(services, query));
      if (!controls) throw new HttpError(503, 'The selected machine is unavailable.');
      return controls.request({ backend_key: GITHUB_CONTROL_KEY, operation });
    }
    app.get('/github/programs', (request) => ask(request.query, 'github_status'));
    app.post('/github/git/install', (request) => ask(request.query, 'github_install_git'));
    app.get('/github/repositories', async (request) => {
      if (access === null) throw new HttpError(503, 'the conversation system is unavailable');
      const ctx = services.identity(request);
      const { repositories, not_listed } = await access.repositories(
        ctx.principal.kind === 'owner' ? null : ctx,
      );
      return {
        repositories: services.database.read((sql) => with_projects(sql, repositories)),
        not_listed,
      };
    });
    app.post('/github/check-waits', async (request) => {
      if (check_waits === null) throw new HttpError(503, 'the conversation system is unavailable');
      const url = is_record(request.body) ? request.body.url : undefined;
      if (typeof url !== 'string') throw new PlannerError('validation', 'url must be text.');
      return { result: await check_waits.wait(services.identity(request), url) };
    });
    app.post('/github/projects', async (request) => {
      const repositories = chosen(request.body);
      const together = is_record(request.body) ? request.body.together : undefined;
      if (together !== undefined && typeof together !== 'string')
        throw new HttpError(422, 'together must be the name of the one project');
      const now = services.clock.nowUnix();
      const projects = services.database.write((tx) =>
        together === undefined
          ? create_chosen_projects(tx, repositories, now)
          : [create_project_together(tx, together, repositories, now)],
      );
      return { projects };
    });
  };
}
