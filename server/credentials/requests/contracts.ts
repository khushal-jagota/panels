import type { CredentialRequestRowBody } from '../../../web/src/lib/conversation/view/contracts.ts';
export type {
  CredentialRequestRowBody,
  RequestReplacement,
  RequestCredential,
  RequestField,
  RequestDelivery,
  RequestDeliveryStatus,
} from '../../../web/src/lib/conversation/view/contracts.ts';
export type CreateCredentialRequestBody = Pick<
  CredentialRequestRowBody,
  | 'request_id'
  | 'name'
  | 'provider'
  | 'use'
  | 'auth_kind'
  | 'header_name'
  | 'fields'
  | 'help'
  | 'help_url'
  | 'replacement'
>;
