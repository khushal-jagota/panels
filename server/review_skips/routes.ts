import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import type { ReviewSkipsResponse } from './contracts.ts';
import { review_body } from '../navigation/views/review_cards.ts';
import { skip_working_text_card } from '../memory/working_text/store.ts';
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

const WORKING_TEXT_SKIP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: { text: { type: 'string' } },
} as const;

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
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
  app.post(
    '/review-skips/working-text',
    { schema: { body: WORKING_TEXT_SKIP_SCHEMA } },
    async (request) => {
      const { text } = request.body as { text: string };
      services.database.write((tx) => skip_working_text_card(tx, text));
      return { text };
    },
  );
  app.post('/review-skips/move-cards', async (request) => {
    const move = parse_review_cards_move(request.body);
    return services.database.write((tx) => {
      move_review_cards(tx, move, Date.now());
      return review_body(tx);
    });
  });
  app.post('/review-skips/order-cards', async (request) => {
    const order = parse_review_cards_order(request.body);
    return services.database.write((tx) => {
      order_review_cards(tx, order, Date.now());
      return review_body(tx);
    });
  });
};
