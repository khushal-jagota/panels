/**
 * The settings that say how a server works, not where it runs. A server move takes along each one
 * that the owner set. A new setting of this kind belongs here, or it is lost in the next move.
 * No secret belongs here, because these values are in the move record and in the instruction.
 */
export const MOVED_SETTINGS: Readonly<Record<string, string>> = {
  tick_seconds: 'REGULAR_STAFF_TICK_SECONDS',
  dispatch_enabled: 'REGULAR_STAFF_DISPATCH_ENABLED',
  automatic_tickets_created_after: 'REGULAR_STAFF_AUTOMATIC_TICKETS_CREATED_AFTER',
  read_threads_lists: 'REGULAR_STAFF_READ_THREADS_LISTS',
  read_threads_versions: 'REGULAR_STAFF_READ_THREADS_VERSIONS',
  notifications_enabled: 'REGULAR_STAFF_NOTIFICATIONS_ENABLED',
  measure_source_timeout_seconds: 'REGULAR_STAFF_MEASURE_SOURCE_TIMEOUT_SECONDS',
  package_list_url: 'REGULAR_STAFF_PACKAGE_LIST_URL',
  push_service_url: 'REGULAR_STAFF_PUSH_SERVICE_URL',
  voice_transcription_base_url: 'REGULAR_STAFF_VOICE_TRANSCRIPTION_BASE_URL',
  voice_transcription_model: 'REGULAR_STAFF_VOICE_TRANSCRIPTION_MODEL',
  apns_key_id: 'REGULAR_STAFF_APNS_KEY_ID',
  apns_team_id: 'REGULAR_STAFF_APNS_TEAM_ID',
  apns_bundle_ids: 'REGULAR_STAFF_APNS_BUNDLE_IDS',
};

const VOICE_SERVICE = [
  'voice_transcription_base_url',
  'voice_transcription_model',
  'voice_transcription_api_key',
];
export interface SettingsToMove {
  readonly settings: Readonly<Record<string, string>>;
  /** The names of the settings for a service on this machine. They stay behind. */
  readonly local_settings: readonly string[];
}
/** On another machine, this address reaches whatever answers there. */
export function is_loopback_address(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const name = new URL(value).hostname.replace(/\.$/, '');
  return (
    name === 'localhost' ||
    name.endsWith('.localhost') ||
    /^(127\.|0\.0\.0\.0$)/.test(name) ||
    ['[::]', '[::1]'].includes(name) ||
    name.startsWith('[::ffff:7f')
  );
}

export function settings_to_move(
  env: Readonly<NodeJS.ProcessEnv>,
  values: Readonly<Record<string, unknown>>,
): SettingsToMove {
  const settings: Record<string, string> = {};
  for (const [name, variable] of Object.entries(MOVED_SETTINGS)) {
    const value = env[variable] ?? values[name];
    if (value != null) settings[name] = String(value);
  }
  const local_settings: string[] = [];
  for (const name of ['package_list_url', 'push_service_url'])
    if (is_loopback_address(settings[name] ?? '')) local_settings.push(name);
  // Its key and model belong to that service, and the key must not go to another one.
  if (is_loopback_address(settings.voice_transcription_base_url ?? ''))
    local_settings.push(...VOICE_SERVICE);
  for (const name of local_settings) delete settings[name];
  return { settings, local_settings };
}

/** Where a server in its own folder finds each secret when no setting names another place. */
export const APNS_KEY_FILE = 'secrets/apns-key.p8';
export const UPDATE_TOKEN_FILE = 'secrets/update-token';
/** Only a move by an older server made this one. */
export const VOICE_KEY_FILE = 'secrets/voice-transcription-key';
