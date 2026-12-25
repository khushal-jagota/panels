import type { CredentialRequestRowBody } from './contracts.ts';
import type { CredentialRequestRuntime } from './runtime.ts';
import { RequestCardOperations } from '../../request_cards/service.ts';
import { credential_requests } from './data.ts';

export class CredentialRequestOperations extends RequestCardOperations<
  CredentialRequestRowBody,
  CredentialRequestRuntime
> {
  constructor(runtime: CredentialRequestRuntime) {
    super(runtime, credential_requests, 'Regular Staff credential request result');
  }
}
