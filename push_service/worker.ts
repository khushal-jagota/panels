/** Cloudflare accepts only handlers and classes as exports of an entry file. */
import type { Database, RequestKind, Services } from './contracts.ts';
import { respond } from './front.ts';
import { ContainerHost, sender_of, type SenderNamespace } from './host.ts';
import { KeptAnswers } from './kept.ts';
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
  SENDER_REQUESTS: Limit;
  WIDE_SENDER_REQUESTS: Limit;
}
interface Context {
  waitUntil(work: Promise<unknown>): void;
}
const limits = (environment: Environment): Record<RequestKind, [Limit, Limit]> => ({
  all: [environment.REQUESTS, environment.WIDE_REQUESTS],
  passes: [environment.PASS_REQUESTS, environment.WIDE_PASS_REQUESTS],
  sender: [environment.SENDER_REQUESTS, environment.WIDE_SENDER_REQUESTS],
});
const kept = new KeptAnswers();
const services = (environment: Environment, context: Context): Services => ({
  database: environment.DB,
  proof_key: environment.PROOF_KEY,
  ...sender_of(environment.SENDER),
  permits: async (requests, { near, wide }) => {
    const [one, many] = limits(environment)[requests];
    return (
      (await one.limit({ key: near })).success &&
      (wide === null || (await many.limit({ key: wide })).success)
    );
  },
  kept,
  finish: (work) => context.waitUntil(work),
});
export default {
  fetch: (request: Request, environment: Environment, context: Context) =>
    respond(request, services(environment, context)),
  scheduled: (_event: unknown, environment: Environment) => clean_up(environment.DB, Date.now()),
};
