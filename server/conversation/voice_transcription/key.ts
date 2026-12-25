/** The key of the transcription service is a saved key, found by its name. */
import { dirname, join } from 'node:path';
import type { HomeKeyName, SavedKeys } from '../../connections/keys/index.ts';
import type { Config } from '../../core/config.ts';
import { is_loopback_address, VOICE_KEY_FILE } from '../../core/moved_settings.ts';

const VOICE_KEY: HomeKeyName = 'Voice transcription';

type VoiceConfig = Pick<
  Config,
  'db_path' | 'voice_transcription_base_url' | 'voice_transcription_api_key'
>;
/** A transcription service on this machine is no outside service, so its key stays a setting. */
const on_this_machine = (config: VoiceConfig): boolean =>
  is_loopback_address(config.voice_transcription_base_url);

/** Null when no key is saved, or when the saved key needs its value again. */
export function voice_key(saved_keys: SavedKeys, config: VoiceConfig): string | null {
  if (on_this_machine(config)) return config.voice_transcription_api_key;
  const secret = saved_keys.get(VOICE_KEY);
  return secret?.kind === 'bearer' ? secret.token : null;
}
export function move_voice_key(saved_keys: SavedKeys, config: VoiceConfig): void {
  const token = config.voice_transcription_api_key;
  if (token !== null && !on_this_machine(config))
    saved_keys.move_in(VOICE_KEY, token, join(dirname(config.db_path), VOICE_KEY_FILE));
}
