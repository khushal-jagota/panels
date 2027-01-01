import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { read_starting_files } from './data.ts';
import { add_starting_file, delete_starting_file, edit_starting_file } from './service.ts';

interface FileAddress {
  Params: { file_set: string; '*': string };
}

export const routes: FastifyPluginAsync<AreaServices> = async (app, { database, clock }) => {
  // Short read: a person writes these files by hand, so there are only some tens of rows.
  app.get('/starting-files', () => ({ starting_files: database.read(read_starting_files) }));
  app.post('/starting-files', (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    return add_starting_file(database, request.body, clock.nowUnix());
  });
  app.patch<FileAddress>('/starting-files/:file_set/*', ({ params, body }, reply) => {
    if (!dictionaryBody(body, reply)) return;
    return edit_starting_file(database, params.file_set, params['*'], body, clock.nowUnix());
  });
  app.delete<FileAddress>('/starting-files/:file_set/*', ({ params }) => {
    delete_starting_file(database, params.file_set, params['*']);
    return { file_set: params.file_set, path: params['*'], deleted: true };
  });
};
