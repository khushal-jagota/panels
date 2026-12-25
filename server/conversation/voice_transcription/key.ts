/** The key of the transcription service is a saved key, found by its name. */
import type { Config } from '../../core/config.ts';
import type { Database } from '../../core/database/contracts.ts';
import { is_loopback_address } from '../../core/moved_settings.ts';
import { connection_paths } from '../../connections/configuration.ts';
import { open_connector_key } from '../../connections/connector/key.ts';
import { create_credential_in_transaction } from '../../connections/keys/actions.ts';
import { voice_key_moved } from '../../connections/keys/old_store.ts';
import { find_metadata } from '../../connections/keys/data.ts';
import { read_secret } from '../../connections/keys/resolver.ts';

export const VOICE_KEY = { scheme: 'local', name: 'Voice transcription' } as const;

type VoiceConfig = Pick<
  Config,
  'db_path' | 'voice_transcription_base_url' | 'voice_transcription_api_key'
>;
/** A transcription service on this machine is no outside service, so its key stays a setting. */
const on_this_machine = (config: VoiceConfig): boolean =>
  is_loopback_address(config.voice_transcription_base_url);

/** Null when no key is saved, or when the saved key needs its value again. */
export function voice_key(database: Database, config: VoiceConfig): string | null {
  if (on_this_machine(config)) return config.voice_transcription_api_key;
  return database.read((sql) => {
    const saved = find_metadata(sql, VOICE_KEY);
    const secret = saved && read_secret(sql, saved, connection_paths(config.db_path).key);
    return secret?.kind === 'bearer' ? secret.token : null;
  });
}
/** Once only, so that a key that the User removes does not come back at the next start. */
export function move_voice_key(database: Database, config: VoiceConfig, now: number): void {
  const token = config.voice_transcription_api_key;
  if (token === null || on_this_machine(config) || database.read(voice_key_moved)) return;
  const paths = connection_paths(config.db_path);
  open_connector_key(database, paths, now);
  database.write((tx) => {
    if (!find_metadata(tx, VOICE_KEY))
      create_credential_in_transaction(
        tx,
        { reference: VOICE_KEY, auth_kind: 'bearer', secret: { kind: 'bearer', token } },
        { now, key_path: paths.key },
      );
    tx.run('UPDATE connection_store SET voice_key_moved=1');
  });
}
