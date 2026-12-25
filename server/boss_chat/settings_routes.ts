import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';

interface PlaceSettings {
  state(): unknown;
  connect(input: Readonly<Record<string, unknown>>): Promise<unknown>;
  disconnect(): void;
}
/** The three requests of Settings for one place. An agent that read the code could link another person. */
export const settings_routes =
  (id: string, name: string, place: PlaceSettings): FastifyPluginAsync<AreaServices> =>
  async (app, services) => {
    const path = `/boss-chat/${id}`;
    const only_the_user = async (request: FastifyRequest) => {
      const caller = services.identity(request).principal;
      if (caller.kind !== 'owner')
        throw new PlannerError('agent_forbidden', `Only the User can connect ${name}`, {
          principal_kind: caller.kind,
        });
    };
    // An error must never reflect a malformed token.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, raw, done) => done(null, raw));
    app.addHook('preHandler', only_the_user);
    app.get(path, async () => place.state());
    app.post(path, (request) => place.connect(fields(request.body)));
    app.delete(path, async () => {
      place.disconnect();
      return place.state();
    });
  };

function fields(raw: unknown): Record<string, unknown> {
  try {
    const body: unknown = JSON.parse(String(raw));
    return is_record(body) ? body : {};
  } catch {
    return {};
  }
}
