/**
 * The settings that say how a server works, not where it runs. A server move takes along each one
 * that the owner set. A new setting of this kind belongs here, or it is lost in the next move.
 * No secret belongs here, because these values are in the move record and in the instruction.
 */
export const MOVED_SETTINGS: Readonly<Record<string, string>> = {
  tick_seconds: 'PLAN_TICK_SECONDS',
  dispatch_enabled: 'PLAN_DISPATCH_ENABLED',
  automatic_tickets_created_after: 'PLAN_AUTOMATIC_TICKETS_CREATED_AFTER',
  read_threads_lists: 'PLAN_READ_THREADS_LISTS',
  notifications_enabled: 'PLAN_NOTIFICATIONS_ENABLED',
  measure_source_timeout_seconds: 'PLAN_MEASURE_SOURCE_TIMEOUT_SECONDS',
  package_list_url: 'PLAN_PACKAGE_LIST_URL',
  voice_transcription_base_url: 'PLAN_VOICE_TRANSCRIPTION_BASE_URL',
  voice_transcription_model: 'PLAN_VOICE_TRANSCRIPTION_MODEL',
  apns_key_id: 'PLAN_APNS_KEY_ID',
  apns_team_id: 'PLAN_APNS_TEAM_ID',
  apns_bundle_ids: 'PLAN_APNS_BUNDLE_IDS',
};

export function settings_to_move(
  env: Readonly<NodeJS.ProcessEnv>,
  values: Readonly<Record<string, unknown>>,
): Record<string, string> {
  const settings: Record<string, string> = {};
  for (const [name, variable] of Object.entries(MOVED_SETTINGS)) {
    const value = env[variable] ?? values[name];
    if (value != null) settings[name] = String(value);
  }
  return settings;
}

/** Where a server in its own folder finds each secret when no setting names another place. */
export const CREDENTIAL_KEY_FILE = 'credential-secrets/key';
export const APNS_KEY_FILE = 'secrets/apns-key.p8';
export const UPDATE_TOKEN_FILE = 'secrets/update-token';
export const VOICE_KEY_FILE = 'secrets/voice-transcription-key';
