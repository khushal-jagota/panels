import type { TransactionSql } from '../core/database/contracts.ts';
export { SCHEMA_VERSION, SUPPORTED_SEMANTICS } from '../shared/navigation.ts';
import type { NavigationRecord, RecordKey, CurrentAuthority } from '../shared/navigation.ts';
export type NavigationKey = readonly [kind: string, id: string];
export interface NavigationAuthority {
  capture(): CurrentAuthority;
  validate(authority: CurrentAuthority): void;
  watch(authority: CurrentAuthority, invalidate: () => void): () => void;
}
export interface NavigationRegistry {
  finalize(tx: TransactionSql): void;
  rebuild(tx: TransactionSql): void;
}
export type { NavigationRecord, RecordKey };
