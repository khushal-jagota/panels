import type { HttpExposure } from '../app.ts';
import { is_record } from '../core/records.ts';

const decision = '/api/tickets/:ticket_id/decision-operations/:operation_id';
const conversation = '/api/conversation/conversations/:conversation_id';
const reads = new Set([
  '/',
  '/_app/*',
  '/assets/*',
  '/static/*',
  '/service-worker.js',
  '/api/meta',
  '/api/health',
  '/api/server-link',
  '/api/navigation/view/snapshot',
  '/api/resource-versions',
  '/api/resource-body',
  '/api/review',
  '/api/review/queue',
  '/api/review/message-positions/:kind/:id',
  '/api/review/unanswered-messages/:conversation_id',
  '/api/review-skips',
  '/api/attention/summary',
  '/api/projects',
  '/api/avatars',
  '/api/tickets',
  '/api/tickets/:ticket_id/workspace',
  '/api/tickets/:ticket_id/workspace/fields/:field',
  '/api/tickets/:ticket_id/workspace/filed-proposals/:conversation_id/:sequence',
  '/api/managers',
  '/api/managers/:item_id/workspace',
  '/api/managers/:item_id/workspace-content',
  '/api/managers/:item_id/page',
  '/api/managers/:item_id/page/readings',
  '/api/managers/chief/page/readings',
  '/api/headlines',
  '/api/managers/chief/conversation',
  '/api/managers/chief/page',
  '/api/managers/chief/review-page',
  '/api/managers/chief/review-page/readings',
  '/api/managers/chief/settings',
  '/api/conversation-history/:kind/:owner_id',
  '/api/machines',
  '/api/cloud-computers',
  '/api/executor/health',
  '/api/drivers',
  '/api/drivers/:driver_kind/icon',
  '/api/worker-types',
  '/api/notifications/settings',
  '/api/notifications/preferences',
  conversation,
  conversation + '/unread-messages',
  conversation + '/events/:sequence/detail',
  conversation + '/view',
  conversation + '/view/pages',
  conversation + '/view/body',
  conversation + '/view/body/content',
  conversation + '/view/receipts',
  decision,
]);
const writes = new Set([decision, '/api/review-skips', conversation + '/owner-read']);
const bodyReads = new Set(['/api/navigation/view/snapshot']);
const resources = new Set([
  '/api/headlines',
  '/api/managers/chief/page',
  '/api/managers/chief/review-page',
  '/api/managers/chief/conversation/start-values',
  '/api/managers/chief/settings',
  '/api/projects?detail=full',
  '/api/avatars',
  '/api/review/queue',
  '/api/review-skips',
  '/api/worker-types',
  '/api/worker-types?supported=true',
]);
const workspaceResource =
  /^\/api\/(?:tickets\/[^/?]+\/workspace(?:\/fields\/[^/?]+)?|managers\/[^/?]+\/workspace-content)$/;
// The names that a chat's rows show.
const titleResource = /^\/api\/(?:tickets|managers)\/[^/?]+\/title$/;
const ticketListResource = /^\/api\/tickets\?detail=summary(?:&|$)/;

export const DEMO_REQUEST_BURST = 240;
export const DEMO_REFUSAL_MESSAGE =
  'This sample home shows sample work only. It does not send messages or run agents.';
const REQUESTS_PER_SECOND = 20;

export function createDemoExposure(now = () => performance.now()): HttpExposure {
  let tokens = DEMO_REQUEST_BURST;
  let last = now();
  return {
    allows(method, route) {
      if (method === 'GET' || method === 'HEAD') return reads.has(route);
      return method === 'POST' && (writes.has(route) || bodyReads.has(route));
    },
    allowsBody(method, route, body) {
      if (method !== 'POST' || route !== decision || !is_record(body)) return true;
      const { attachments } = body;
      return attachments === undefined || (Array.isArray(attachments) && attachments.length === 0);
    },
    allowsResourceKey(key) {
      return (
        resources.has(key) ||
        workspaceResource.test(key) ||
        titleResource.test(key) ||
        ticketListResource.test(key)
      );
    },
    admitTraffic() {
      const current = now();
      tokens = Math.min(
        DEMO_REQUEST_BURST,
        tokens + ((current - last) * REQUESTS_PER_SECOND) / 1000,
      );
      last = current;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
    bodyLimit: 64 * 1024,
    maxLiveConnections: 16,
    maxLiveSubscriptions: 16,
    executorTransport: false,
    refusalMessage: DEMO_REFUSAL_MESSAGE,
  };
}
