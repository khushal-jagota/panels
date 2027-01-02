import { SavedKeys } from '../../connections/keys/index.ts';
import type { SlotParticipant } from '../../measure_sources/participants.ts';
import type { ConnectionOperations } from '../../connections/service.ts';
import type { WatchConnections } from '../../watches/look.ts';
import type { AskSmallAgent } from '../../small_agent/index.ts';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { withWriteAdmission, type Database } from '../database/index.ts';
import { is_chief_change, record_chief_change } from '../../chief_changes/data.ts';
import type { Config } from '../config.ts';
import type { Clock } from '../clock.ts';
import type { RequestIdentity } from '../contracts.ts';
import type { DatabaseReaders } from '../../database_readers/index.ts';
import type { ChangeSignal } from '../changes/index.ts';
import { SCRIPT_HOME } from '../../agent_identity/scripts.ts';
import {
  request_identity,
  requestContext,
  TRUSTED_INGRESS_CONFIGURED,
  REQUEST_IDENTITY_READER,
} from './identity.ts';
import { requestAdmission } from './intake.ts';
import type { AdmissionDependencies } from './intake.ts';
import type { AttachmentUploadService } from '../../conversation/attachment_uploads/service.ts';
import type { ConversationSystem } from '../../conversation/contracts.ts';
import type { NavigationAuthority } from '../../navigation/contracts.ts';
import type { ChatPreviews } from '../../files/chat_previews.ts';
import type { HomeGitHubAccess } from '../../github/access.ts';
import type { LiveSubscriptions } from '../../live_updates/registry.ts';
import type { Things } from '../../things/index.ts';
export interface AreaServices {
  /** Shared by the reads enabled in the server configuration. */
  readers?: DatabaseReaders;
  changes?: { subscribe(callback: () => void): () => void };
  conversationSystem?: ConversationSystem;
  agent_sign_ins?: Pick<import('../../agent_sign_ins/index.ts').AgentSignIns, 'forget_removed'>;
  uploads?: AttachmentUploadService;
  chatPreviews?: ChatPreviews;
  signalAuthority?: NavigationAuthority;
  live_subscriptions?: LiveSubscriptions;
  things?: Things;
  allowsResourceKey?: (key: string) => boolean;
  github?: Pick<HomeGitHubAccess, 'pull_requests'>;
  database: Database;
  config: Config;
  clock: Clock;
  saved_keys: SavedKeys;
  identity: (request: FastifyRequest) => RequestIdentity;
}
export interface OwnedAreaContext extends Omit<AreaServices, 'identity'> {
  readonly connections?: WatchConnections & Pick<ConnectionOperations, 'only_reads'>;
  readonly small_agent?: AskSmallAgent;
  readonly check_waits?: SlotParticipant;
  changes: ChangeSignal;
  /** The address at which this home listens, for the programs that it starts. */
  readonly home_address?: Promise<string | null>;
  assert_database_owned(): void;
}
export interface Area {
  prefix: string;
  routes: FastifyPluginAsync<AreaServices>;
  admission?: AdmissionDependencies;
}
export interface PreparedAreaRoutes {
  readonly routes: FastifyPluginAsync<AreaServices>;
  start(): void | Promise<void>;
}
/** Every ordinary area passes this door; executor transport has a separate boundary. */
export function registerArea(
  app: FastifyInstance,
  area: Area,
  services: Omit<AreaServices, 'identity' | 'saved_keys'> &
    Partial<Pick<AreaServices, 'saved_keys'>>,
): void {
  const saved_keys =
    services.saved_keys ??
    new SavedKeys(services.database, services.config, () => services.clock.nowUnix());
  app.register(
    async (scope) => {
      scope.addHook('onRequest', async (request: FastifyRequest) => {
        Object.assign(request, {
          [SCRIPT_HOME]: services.database,
          [TRUSTED_INGRESS_CONFIGURED]: Boolean(services.config.trusted_ingress_provider),
          [REQUEST_IDENTITY_READER]: () =>
            services.database.read((sql) => requestContext(request, sql)),
        });
      });
      scope.addHook('preHandler', async (request: FastifyRequest) => {
        services.database.read((sql) => requestAdmission(sql, request, area.admission));
      });
      scope.addHook('onSend', async (request, reply) => {
        if (reply.statusCode >= 400) return;
        const path = request.url.split('?')[0]!;
        if (!is_chief_change(request.method, path)) return;
        try {
          services.database.write((tx) => {
            if (requestContext(request, tx).principal.kind !== 'chief') return;
            const changed_at = services.clock.nowUnix();
            record_chief_change(tx, { changed_at, method: request.method, path });
          });
        } catch (error) {
          // The change itself is done, so its answer still goes out.
          console.error('a change of The Boss was not recorded', path, error);
        }
      });
      scope.addHook('onRoute', (route) => {
        if (route.method === 'GET' || route.method === 'HEAD' || route.method === 'OPTIONS') return;
        const handle = route.handler;
        route.handler = function (request, reply) {
          return withWriteAdmission(
            services.database,
            (sql) => requestAdmission(sql, request, area.admission),
            () => handle.call(this, request, reply),
          );
        };
      });
      await scope.register(area.routes, {
        ...services,
        saved_keys,
        identity: (request) => services.database.read((sql) => request_identity(request, sql)),
      });
    },
    { prefix: area.prefix },
  );
}
