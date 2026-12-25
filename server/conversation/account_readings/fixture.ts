import type { TransactionSql } from '../../core/database/contracts.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { empty_machine_snapshot } from '../../executor/backend_snapshot.ts';
import { model } from '../snapshot/catalogs/readers.ts';
import type { BackendIdentityStatus, BackendModel } from '../snapshot/contracts.ts';
import { keep_card } from './index.ts';

export function seed_card(
  tx: TransactionSql,
  machine_id: string,
  program: string,
  card: {
    installed?: boolean;
    identity?: { status: BackendIdentityStatus };
    available_models: (Pick<BackendModel, 'model_id'> & Partial<BackendModel>)[];
    default_model_id?: string | null;
    models_complete?: boolean;
  },
  read_at?: Date,
  account_id = program,
) {
  const backend_key = parse_backend_instance_id(program);
  keep_card(
    tx,
    { machine_id, backend_key, account_id },
    {
      snapshot: {
        ...empty_machine_snapshot(backend_key),
        ...card,
        backend_key,
        diagnoses: [],
        identity: card.identity
          ? { account_label: null, detail: null, login_command: null, ...card.identity }
          : null,
        available_models: card.available_models.map(model),
      },
      read_at,
    },
  );
}
