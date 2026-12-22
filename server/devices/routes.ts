/** The Devices list in Settings, and Remove. Writes use the ordinary owner boundary. */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { parse_client_identity } from '../client_versions/identity.ts';
import type { ClientIdentity } from '../client_versions/contracts.ts';
import { list_devices, remove_device } from './data.ts';

/** The middleware already checked the header. It names the caller and grants nothing. */
function calling_device(request: FastifyRequest): ClientIdentity | null {
  const header = request.headers['x-panels-client'];
  return header === undefined ? null : parse_client_identity([header].flat());
}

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
