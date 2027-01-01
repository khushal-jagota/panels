/** Version identity is diagnostic data, never an authentication credential. */
export const CLIENT_IDENTITY_HEADER = 'X-Regular-Staff-Client';
export type {
  ClientKind,
  ClientIdentity,
  ClientCompatibility,
  ReleaseParts,
  ClientVersionMeta,
} from './view_contracts.d.ts';
/** The refusal a removed installation receives. Its app erases itself on this code. */
export const DEVICE_REMOVED_CODE = 'device_removed';
