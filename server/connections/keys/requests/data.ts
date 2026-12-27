import { CredentialRequestEventPayload } from '../../../conversation/events.ts';
import { RequestCards } from '../../../request_cards/delivery.ts';
import type { CardRow } from '../../../request_cards/delivery.ts';
import type { CredentialRequestRowBody } from './contracts.ts';
import { decode_snapshot } from './logic/validation.ts';
export { encoded } from '../../../request_cards/delivery.ts';

export interface CredentialRequestRow extends CardRow {
  request_id: string;
  request_json: string;
}
export const connection_key_requests = new RequestCards<
  CredentialRequestRowBody,
  CredentialRequestRow
>({
  cards: 'connection_key_requests',
  attempts: 'connection_key_request_delivery_attempts',
  key: 'request_id',
  missing: 'credential request not found',
  decode: decode_snapshot,
  id: (body) => body.request_id,
  event: (body) => new CredentialRequestEventPayload({ request: body }),
});
