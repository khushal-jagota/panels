/** Cloudflare refuses an entry file with other exports. */
import { forget_senders, respond, type PackageDatabase } from './service.ts';

interface Environment {
  DB: PackageDatabase;
}
export default {
  fetch: (request: Request, environment: Environment) => respond(request, environment.DB),
  scheduled: (_event: unknown, environment: Environment) => forget_senders(environment.DB),
};
