import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { HttpError } from '../core/http/errors.ts';
import { install_number, selected_machine } from '../conversation/snapshot/routes.ts';
import type { MachineBackendControls } from '../executor/backend_control_relay.ts';
import type { BackendRequest } from '../executor/wire.generated.ts';
import { is_record } from '../core/records.ts';
import { GITHUB_CONTROL_KEY } from './contracts.ts';
import type { GitHubRepository } from './contracts.ts';
import { create_chosen_projects, create_project_together, with_projects } from './projects.ts';

export interface GitHubRouteOptions {
  readonly machine_controls: (machine_id: string) => MachineBackendControls | null;
}
function chosen(body: unknown): Pick<GitHubRepository, 'full_name' | 'default_branch'>[] {
  const repositories = is_record(body) ? body.repositories : undefined;
  if (!Array.isArray(repositories)) throw new HttpError(422, 'repositories must be a list');
  return repositories.map((item: unknown) => {
    if (
      !is_record(item) ||
      typeof item.full_name !== 'string' ||
      typeof item.default_branch !== 'string'
    )
      throw new HttpError(422, 'each repository needs full_name and default_branch');
    return { full_name: item.full_name, default_branch: item.default_branch };
  });
}
export function create_github_routes({
  machine_controls,
}: GitHubRouteOptions): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    async function ask(query: unknown, request: Omit<BackendRequest, 'backend_key'>) {
      const controls = machine_controls(selected_machine(services, query));
      if (!controls) throw new HttpError(503, 'The selected machine is unavailable.');
      return controls.request({ backend_key: GITHUB_CONTROL_KEY, ...request });
    }
    app.get('/github', (request) => ask(request.query, { operation: 'github_status' }));
    app.get('/github/sign-in', (request) => ask(request.query, { operation: 'sign_in_read' }));
    app.post('/github/sign-in', (request) => ask(request.query, { operation: 'sign_in_start' }));
    app.delete('/github/sign-in', (request) => ask(request.query, { operation: 'sign_out' }));
    app.delete<{ Params: { session_id: string } }>('/github/sign-in/:session_id', (request) =>
      ask(request.query, {
        operation: 'sign_in_cancel',
        session_id: request.params.session_id,
      }),
    );
    app.post('/github/install', (request) =>
      ask(request.query, {
        operation: 'install_backend',
        update_id: install_number(services, request),
      }),
    );
    app.post('/github/git', (request) => ask(request.query, { operation: 'github_use_for_git' }));
    app.post('/github/git/install', (request) =>
      ask(request.query, { operation: 'github_install_git' }),
    );
    app.get('/github/repositories', async (request) => {
      const { repositories } = await ask(request.query, { operation: 'github_repositories' });
      return {
        repositories: services.database.read((sql) =>
          with_projects(sql, repositories as unknown as GitHubRepository[]),
        ),
      };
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
