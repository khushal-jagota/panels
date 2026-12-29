import { CHIEF, PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { PromptDeliveryRefused, PromptDeliverySuppressed } from '../conversation/contracts.ts';
import { send_message } from '../message_delivery/service.ts';
import { ReviewSort } from './reorganize.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import type { ReviewSkipsResponse } from './contracts.ts';
import { review_body } from '../navigation/views/review_cards.ts';
import { skip_claims_card } from './claims.ts';
import { move_review_cards, parse_review_cards_move } from './move.ts';
import { order_review_cards, parse_review_cards_order } from './order.ts';
import { parse_review_skips_write, read_review_skips, write_review_skips } from './data.ts';

const CLAIMS_SKIP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['newest'],
  properties: { newest: { type: 'integer' } },
} as const;

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const sort = new ReviewSort();
  app.get('/review-skips/reorganize', async () => ({ request: sort.status() }));
  app.post('/review-skips/reorganize', async (request) => {
    const identity = services.identity(request);
    if (identity.principal.kind !== 'owner')
      throw new PlannerError('validation', 'Only the User can request a new order.');
    const system = services.conversationSystem;
    if (!system) throw new PlannerError('validation', 'Conversations are unavailable.');
    return {
      request: await sort.start(async (id, prompt) => {
        const { fate } = await send_message(
          system,
          services.database,
          services.clock,
          identity,
          CHIEF,
          prompt,
          'steer',
          {
            sender_message_id: id,
            system_message: true,
          },
        );
        return !(fate instanceof PromptDeliveryRefused || fate instanceof PromptDeliverySuppressed);
      }),
    };
  });
  app.get('/review-skips', async (): Promise<ReviewSkipsResponse> => ({
    entries: services.database.read(read_review_skips),
  }));
  app.post('/review-skips', async (request): Promise<ReviewSkipsResponse> => {
    const sent = parse_review_skips_write(request.body);
    return {
      entries: services.database.write((tx) => {
        write_review_skips(tx, sent);
        return read_review_skips(tx);
      }),
    };
  });
  app.post('/review-skips/claims', { schema: { body: CLAIMS_SKIP_SCHEMA } }, async (request) => {
    const { newest } = request.body as { newest: number };
    services.database.write((tx) => skip_claims_card(tx, newest));
    return { newest };
  });
  app.post('/review-skips/move-cards', async (request) => {
    const move = parse_review_cards_move(request.body);
    return services.database.write((tx) => {
      move_review_cards(tx, move, Date.now());
      return review_body(tx);
    });
  });
  app.post('/review-skips/order-cards', async (request) => {
    const body = is_record(request.body) ? request.body : {};
    const job = body.request_id === undefined ? null : sort.pending(body.request_id);
    if (body.failed === true) {
      if (!job) throw new PlannerError('validation', 'Name the Review request.');
      job.state = 'failed';
      return { failed: true };
    }
    const order = parse_review_cards_order(request.body);
    const result = services.database.write((tx) => {
      order_review_cards(tx, order, Date.now());
      return review_body(tx);
    });
    if (job) job.state = 'done';
    return result;
  });
};
