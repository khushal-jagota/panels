import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { PlannerError } from '../../core/contracts.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { child_lifetime, signal_child } from '../../lifecycle/owned_processes.ts';
import { scalarQueries } from '../../list_reads/http.ts';
import { search_query } from './contracts.ts';
import type { SearchReply, SearchRequest, SearchResponse } from './reader.ts';

const SEARCH_DEADLINE_MS = 8_000;
const READER = fileURLToPath(new URL('./reader.ts', import.meta.url));

interface PersistentReader {
  child: ChildProcess;
  closed: Promise<void>;
  inflight: { id: number; resolve: (response: SearchResponse) => void } | null;
}

export function createConversationSearchRoutes(
  children: OwnedOneShotChildren,
  deadline_ms = SEARCH_DEADLINE_MS,
): FastifyPluginAsync<AreaServices> {
  let active = false;
  let next_id = 1;
  let current: PersistentReader | undefined;

  function kill_reader(reader: PersistentReader | undefined): Promise<void> {
    if (!reader) return Promise.resolve();
    if (current === reader) current = undefined;
    signal_child(reader.child, 'SIGKILL', false);
    return reader.closed;
  }

  function ensure_reader(): PersistentReader {
    if (current && current.child.connected && current.child.exitCode === null) return current;
    const child = children.spawn(process.execPath, [READER], {
      detached: false,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const reader: PersistentReader = {
      child,
      closed: Promise.resolve(),
      inflight: null,
    };
    child.on('message', (message: SearchReply) => {
      if (reader.inflight && message.id === reader.inflight.id) {
        const pending = reader.inflight;
        reader.inflight = null;
        pending.resolve(message.response);
      }
    });
    reader.closed = child_lifetime(child).closed.then(() => {
      if (current === reader) current = undefined;
      if (reader.inflight) {
        const pending = reader.inflight;
        reader.inflight = null;
        pending.resolve({
          error: `reader_exited_${child.exitCode ?? child.signalCode ?? 'unknown'}`,
        });
      }
    });
    current = reader;
    return reader;
  }

  const on_shutdown = () => {
    void kill_reader(current);
  };
  children.signal.addEventListener('abort', on_shutdown, { once: true });

  return async (app, services) => {
    app.addHook('onClose', async () => {
      children.signal.removeEventListener('abort', on_shutdown);
      await kill_reader(current);
    });

    app.get<{ Querystring: Record<string, string | undefined> }>(
      '/search',
      async (request, reply) => {
        const { principal } = services.identity(request);
        const query = search_query(scalarQueries(request.query));
        if (children.signal.aborted)
          return reply.code(503).send({
            error: {
              code: 'retry_later',
              message: 'Conversation search stopped during server shutdown.',
            },
          });
        if (active)
          return reply.code(429).send({
            error: {
              code: 'retry_later',
              message: 'A conversation search is already running. Try again shortly.',
            },
          });

        const deadline = AbortSignal.any([children.signal, AbortSignal.timeout(deadline_ms)]);
        active = true;
        const reader = ensure_reader();
        const id = next_id++;
        const answer = new Promise<SearchResponse>((resolve) => {
          reader.inflight = { id, resolve };
        });
        const input: SearchRequest = {
          id,
          database_path: services.config.db_path,
          caller: { kind: principal.kind, id: principal.id },
          query,
        };
        reader.child.send(input, (error) => {
          if (error) void kill_reader(reader);
        });

        const outcome = await observe_promise(answer, deadline);
        if (!outcome.completed) {
          // SIGKILL interrupts SQLite immediately; hold the slot only until the OS process exits.
          void kill_reader(reader).finally(() => {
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

        const response = outcome.value;
        if ('error' in response && response.error === 'stale_cursor')
          throw new PlannerError(
            'validation',
            'The search cursor no longer matches. Start a new search.',
          );
        if ('error' in response) {
          console.error('Conversation search reader failed:', response.error);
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
