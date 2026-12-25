/** Cloudflare accepts only handlers and classes as exports of an entry file. */
import type { Database, Services } from './contracts.ts';
import { respond } from './front.ts';
import { ContainerHost, sender_of, type SenderNamespace } from './host.ts';
import { clean_up } from './passes.ts';
import SENDER from './sender.txt';

export class SenderHost extends ContainerHost {
  protected readonly source = SENDER;
}

interface Environment {
  DB: Database;
  SENDER: SenderNamespace;
  PASS_REQUESTS: { limit(options: { key: string }): Promise<{ success: boolean }> };
}
const services = (environment: Environment): Services => ({
  database: environment.DB,
  sender: sender_of(environment.SENDER),
  permits: async (key) => (await environment.PASS_REQUESTS.limit({ key })).success,
});
export default {
  fetch: (request: Request, environment: Environment) => respond(request, services(environment)),
  scheduled: (_event: unknown, environment: Environment) => clean_up(environment.DB, Date.now()),
};
