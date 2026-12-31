import { MAC_RUNTIME_ARCHIVE_NAME } from '../../../execution_configuration.ts';

export {
  MACHINE_UPDATE_SCHEMA_VERSION,
  MAX_MAC_RUNTIME_ARCHIVE_BYTES,
  MAX_MAC_RUNTIME_EXPANDED_BYTES,
  MAX_MAC_RUNTIME_MANIFEST_BYTES,
  MAX_MACHINE_UPDATE_DETAIL_CHARACTERS,
  MAC_RUNTIME_ARCHIVE_NAME,
  MAC_RUNTIME_MANIFEST_NAME,
} from '../../../execution_configuration.ts';

export const LINUX_RUNTIME_ARCHIVE_NAME = 'panels-linux-executor.tar.gz';
/** A later release has only the second name of each. */
export const RUNTIME_ARCHIVE_NAMES = {
  linux: [LINUX_RUNTIME_ARCHIVE_NAME, 'regular-staff-linux-executor.tar.gz'],
  darwin: [MAC_RUNTIME_ARCHIVE_NAME, 'regular-staff-mac-runtime.tar.gz'],
} as const;
export const LINUX_RUNTIME_PROOF_NAME = 'linux-executor-publication.json';
export const MAC_SIGNING_PROOF_NAME = 'signing-proof.json';
export const MAX_MAC_SIGNING_PROOF_BYTES = 16 * 1024;
export const MAC_RUNTIME_INSPECTION_TIMEOUT_SECONDS = 120;

export const MACHINE_TRIAL_RECOVERY_MS = 5 * 60 * 1000;
