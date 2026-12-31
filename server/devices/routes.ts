/** The Devices list in Settings, and Remove. Writes use the ordinary owner boundary. */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { declared_client } from '../client_versions/identity.ts';
import { list_devices, remove_device } from './data.ts';

const calling_device = (request: FastifyRequest) =>
  declared_client(request.headers['x-regular-staff-client']);

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.get('/devices', async (request) =>
    services.database.read((sql) => list_devices(sql, calling_device(request))),
  );
  app.delete<{ Params: { kind: string; device_id: string } }>(
    '/devices/:kind/:device_id',
    async (request) => {
      services.database.write((tx) =>
        remove_device(tx, request.params, calling_device(request), services.clock.nowUnix()),
      );
      return { removed: true };
    },
  );
};
