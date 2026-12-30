/** Cloudflare accepts only handlers and classes as exports of an entry file. */
import type { Database, Services } from './contracts.ts';
import { respond } from './front.ts';
import { ContainerHost, sender_of, type SenderNamespace } from './host.ts';
import { clean_up } from './passes.ts';
import SENDER from './sender.txt';

export class SenderHost extends ContainerHost {
  protected readonly source = SENDER;
}

interface Limit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
interface Environment {
  DB: Database;
  PROOF_KEY?: string;
  SENDER: SenderNamespace;
  REQUESTS: Limit;
  WIDE_REQUESTS: Limit;
  PASS_REQUESTS: Limit;
  WIDE_PASS_REQUESTS: Limit;
}
const services = (environment: Environment): Services => ({
  database: environment.DB,
  proof_key: environment.PROOF_KEY,
  ...sender_of(environment.SENDER),
  permits: async (requests, { near, wide }) => {
    const [one, many] =
      requests === 'all'
        ? [environment.REQUESTS, environment.WIDE_REQUESTS]
        : [environment.PASS_REQUESTS, environment.WIDE_PASS_REQUESTS];
    return (
      (await one.limit({ key: near })).success &&
      (wide === null || (await many.limit({ key: wide })).success)
    );
  },
});
export default {
  fetch: (request: Request, environment: Environment) => respond(request, services(environment)),
  scheduled: (_event: unknown, environment: Environment) => clean_up(environment.DB, Date.now()),
};
