import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { body_opt_str } from '../tickets/routes.ts';
import { read_manager_package, save_draft } from './data.ts';
import { parse_package_text } from './logic/package.ts';
import { add_package, list_packages, publish_package, read_package } from './service.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database } = services;
  type Listed = { Params: { package_id: string } };
  type OfManager = { Params: { item_id: string } };
  app.get('/packages', () => list_packages(services));
  app.get<Listed>('/packages/:package_id', (request) =>
    read_package(services, request.params.package_id),
  );
  app.post<Listed>('/packages/:package_id/add', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    return add_package(services, services.identity(request), request.params.package_id, {
      id: body_opt_str(request.body, 'project_id'),
      name: body_opt_str(request.body, 'project'),
    });
  });
  app.get<OfManager>('/managers/:item_id/package', (request) =>
    database.read((sql) => read_manager_package(sql, request.params.item_id)),
  );
  app.put<OfManager>('/managers/:item_id/package', (request) => {
    const draft = parse_package_text(request.body);
    return database.write((tx) => {
      save_draft(tx, request.params.item_id, draft);
      return read_manager_package(tx, request.params.item_id);
    });
  });
  app.post<OfManager>('/managers/:item_id/package/publish', async (request, reply) => {
    // A package goes to strangers. The Boss stands above every Manager, but only a person sends it out.
    if (services.identity(request).principal.kind !== 'owner')
      throw new PlannerError('agent_forbidden', 'Only the User can publish a package.');
    if (!dictionaryBody(request.body, reply)) return;
    await publish_package(services, request.params.item_id, request.body.draft_revision);
    return database.read((sql) => read_manager_package(sql, request.params.item_id));
  });
};
