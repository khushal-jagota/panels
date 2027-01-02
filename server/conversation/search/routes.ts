import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { PlannerError } from '../../core/contracts.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import { RequestWorker } from '../../core/request_worker.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { scalarQueries } from '../../list_reads/http.ts';
import { search_query } from './contracts.ts';
import type { SearchRequest, SearchResponse } from './reader.ts';

const SEARCH_DEADLINE_MS = 8_000;
const READER = new URL('./reader.ts', import.meta.url);

export function createConversationSearchRoutes(
  children: OwnedOneShotChildren,
  deadline_ms = SEARCH_DEADLINE_MS,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const worker = new RequestWorker<SearchRequest, SearchResponse>(READER, {
      workerData: { database_path: services.config.db_path },
    });
    let active = false;
    let stopping: Promise<void> | undefined;
    const stop_worker = () => {
      if (!stopping) {
        stopping = worker.stop().finally(() => {
          stopping = undefined;
        });
      }
      return stopping;
    };
    app.addHook('onClose', () => stop_worker());

    app.get<{ Querystring: Record<string, string | undefined> }>(
      '/search',
      async (request, reply) => {
        const { principal } = services.identity(request);
        const query = search_query(scalarQueries(request.query));
        if (active)
          return reply.code(429).send({
            error: {
              code: 'retry_later',
              message: 'A conversation search is already running. Try again shortly.',
            },
          });
        if (children.signal.aborted)
          return reply.code(503).send({
            error: {
              code: 'retry_later',
              message: 'Conversation search stopped during server shutdown.',
            },
          });

        const deadline = AbortSignal.any([children.signal, AbortSignal.timeout(deadline_ms)]);
        active = true;
        let response: SearchResponse | undefined;
        let worker_error: unknown;
        const input: SearchRequest = {
          caller: { kind: principal.kind, id: principal.id },
          query,
        };
        const finished = worker.ask(input).then(
          (result) => {
            response = result;
          },
          (error: unknown) => {
            worker_error = error;
          },
        );
        if (!(await observe_promise(finished, deadline)).completed) {
          void stop_worker().finally(() => {
            active = false;
          });
          return reply.code(503).send({
            error: {
              code: 'retry_later',
              message: children.signal.aborted
                ? 'Conversation search stopped during server shutdown.'
                : 'Conversation search reached its time limit. Try a narrower date range with --since or --before.',
            },
          });
        }
        active = false;
        if (response && 'error' in response && response.error === 'stale_cursor')
          throw new PlannerError(
            'validation',
            'The search cursor no longer matches. Start a new search.',
          );
        if (!response || 'error' in response) {
          console.error('Conversation search reader failed:', response?.error ?? worker_error);
          return reply.code(503).send({
            error: {
              code: 'retry_later',
              message: 'Conversation search is temporarily unavailable.',
            },
          });
        }
        return response.results;
      },
    );
  };
}
