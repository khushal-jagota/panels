import type { CredentialRequestRowBody } from './contracts.ts';
import { RequestCardOperations } from '../../../request_cards/service.ts';
import type { RequestCardRuntime } from '../../../request_cards/service.ts';
import { connection_key_requests } from './data.ts';

export class CredentialRequestOperations extends RequestCardOperations<CredentialRequestRowBody> {
  constructor(runtime: RequestCardRuntime) {
    super(runtime, connection_key_requests, 'Regular Staff credential request result');
  }
}
