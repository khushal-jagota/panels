import { PlannerError } from '../core/contracts.ts';
import { catalog_ids } from '../connections/connected.ts';
import { read_answer } from '../database_readers/index.ts';
import { change_setup } from './install.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { write_with_chat_rows } from '../conversation/courtesy_rows.ts';
import { PackageDraftedEventPayload } from '../conversation/events.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { announce_change_after_commit } from '../core/database/index.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { chat_has_package_card, read_manager_package, save_draft } from './data.ts';
import { parse_package_text } from './logic/package.ts';
import { add_package, list_packages, publish_package, read_package } from './service.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database } = services;
  type Listed = { Params: { package_id: string } };
  type OfManager = { Params: { item_id: string } };
  app.get<OfManager>('/managers/:item_id/setup', async (request, reply) => {
    const body = await read_answer(services, 'manager_setup', request.params.item_id, 'long');
    return reply.type('application/json; charset=utf-8').send(body);
  });
  app.post<OfManager>('/managers/:item_id/setup', (request, reply) => {
    if (services.identity(request).principal.kind !== 'owner')
      throw new PlannerError('agent_forbidden', 'Only the User can change this setup.');
    const body = request.body;
    if (!dictionaryBody(body, reply)) return;
    return database.write((tx) => {
      const result = change_setup(tx, request.params.item_id, body, services.clock.nowUnix());
      announce_change_after_commit(tx);
      return result;
    });
  });
  app.get('/packages', () => list_packages(services));
  app.get<Listed>('/packages/:package_id', (request) =>
    read_package(services, request.params.package_id),
  );
  app.post<Listed>('/packages/:package_id/add', async (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    const { principal } = services.identity(request);
    return add_package(
      services,
      request.params.package_id,
      principal,
      request.body.content_hash,
      request.body,
    );
  });
  app.get<OfManager>('/managers/:item_id/package', (request) =>
    database.read((sql) => read_manager_package(sql, request.params.item_id, services.config)),
  );
  app.put<OfManager>('/managers/:item_id/package', (request) => {
    const draft = parse_package_text(request.body, catalog_ids());
    const revision = request.headers['if-match'];
    const manager_id = request.params.item_id;
    const chat = services.identity(request).conversationId;
    const save = (tx: TransactionSql) => {
      if (
        revision !== undefined &&
        String(read_manager_package(tx, manager_id, services.config).draft_revision) !== revision
      )
        throw new PlannerError(
          'revision_conflict',
          'The draft changed. Read the latest copy and try again.',
        );
      save_draft(tx, manager_id, draft);
      // A write from a chat is silent, and an open page must read the new draft.
      announce_change_after_commit(tx);
      return read_manager_package(tx, manager_id, services.config);
    };
    return write_with_chat_rows(
      services.conversationSystem,
      chat,
      (tx) => ({
        value: save(tx),
        // One card stands in each chat, and it shows every later draft.
        payloads: chat_has_package_card(tx, chat!)
          ? []
          : [new PackageDraftedEventPayload({ manager_id, title: draft.title })],
      }),
      () => database.write(save),
    );
  });
  app.post<OfManager>('/managers/:item_id/package/publish', async (request, reply) => {
    require_user_rights(
      services,
      request,
      'Only the User or The Boss can publish a Manager’s draft.',
    );
    if (!dictionaryBody(request.body, reply)) return;
    await publish_package(services, request.params.item_id, request.body.draft_revision);
    return database.read((sql) =>
      read_manager_package(sql, request.params.item_id, services.config),
    );
  });
};
