import type { Principal } from '../../../core/contracts.ts';
import type { TransactionSql } from '../../../core/database/contracts.ts';
import type { Vault } from '../../vault.ts';
import type { CredentialRequestRowBody } from './contracts.ts';
import { RequestCardOperations } from '../../../request_cards/service.ts';
import type { RequestCardRuntime } from '../../../request_cards/service.ts';
import { connection_key_requests } from './data.ts';
// After the cards, because its imports read them and a cycle leads back here.
import * as actions from './actions.ts';

export class CredentialRequestOperations extends RequestCardOperations<CredentialRequestRowBody> {
  constructor(runtime: RequestCardRuntime) {
    super(runtime, connection_key_requests, 'Regular Staff credential request result');
  }

  save(
    request_id: string,
    given: { principal: Principal; name: unknown; value: unknown; expected_revision: unknown },
    vault: Vault,
  ): Promise<CredentialRequestRowBody> {
    return this.settle(request_id, (tx) =>
      actions.save(tx, request_id, { ...given, now: this.runtime.now(), vault }),
    );
  }
  reject(request_id: string, principal: Principal): Promise<CredentialRequestRowBody> {
    return this.settle(request_id, (tx) =>
      actions.reject(tx, request_id, { principal, now: this.runtime.now() }),
    );
  }
  retry(request_id: string, principal: Principal): Promise<CredentialRequestRowBody> {
    return this.settle(request_id, (tx) =>
      actions.retry(tx, request_id, { principal, now: this.runtime.now() }),
    );
  }
  /** Reads the present key into the request, after another change of that key. */
  review(request_id: string, principal: Principal): Promise<CredentialRequestRowBody> {
    return this.shield_operation(() =>
      this.runtime.core.record_events_transaction(this.origin(request_id), (tx) =>
        actions.review(tx, request_id, { principal, now: this.runtime.now() }),
      ),
    );
  }
  private settle(
    request_id: string,
    change: (tx: TransactionSql) => ReturnType<typeof actions.save>,
  ): Promise<CredentialRequestRowBody> {
    const origin = this.origin(request_id);
    return this.shield_operation(async () => {
      const [, attempt] = await this.runtime.core.record_events_transaction(origin, change);
      return await this.dispatch(request_id, attempt);
    });
  }
  private origin(request_id: string): string {
    return this.runtime.database.read(
      (sql) => connection_key_requests.row(sql, request_id).conversation_id,
    );
  }
}
