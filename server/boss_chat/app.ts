/** What the app can do with The Boss beside its chat, for the places. */
import { account_name_to_show, accounts_on_machine } from '../agent_accounts/index.ts';
import type { SavedKeys } from '../connections/keys/index.ts';
import type { UsageAccounts } from '../conversation/backend_usage/accounts.ts';
import type { BackendHttpRuntime, BackendModel } from '../conversation/snapshot/contracts.ts';
import { transcribe_conversation_audio } from '../conversation/voice_transcription/index.ts';
import { VOICE_ANSWER_LIMIT_SECONDS } from '../conversation/voice_transcription/configuration.ts';
import { voice_key } from '../conversation/voice_transcription/key.ts';
import type { Config } from '../core/config.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import type { WaitingClaim } from '../memory/contracts.ts';

export interface AppControls {
  /** Undefined while the memory is off. */
  memory(): ClaimsOfTheNight | undefined;
  /** Null without a key for the transcription. */
  transcribe(bytes: Uint8Array, media_type: string): Promise<string | null>;
  programs(machine_id: string): Promise<ProgramAccount[]>;
  program_name(backend_key: string): string;
  usage(sql: ReadSql): UsageAccounts;
  /** Ends when the figures are new. */
  refresh_usage(): Promise<void>;
  /** Gives the ID of the move. */
  move_boss(machine_id: string): string;
}
interface ClaimsOfTheNight {
  claims(): readonly WaitingClaim[];
  judge(claims: readonly number[], accepted: boolean): void;
}
/** One program with one of its accounts, as the model picker of the app offers it. */
export interface ProgramAccount {
  readonly backend_key: BackendInstanceId;
  readonly account_id: string;
  readonly name: string;
  readonly models: readonly BackendModel[];
  readonly default_model_id: string | null;
  readonly efforts: readonly string[];
}

export async function programs_on(
  runtime: BackendHttpRuntime,
  database: Database,
  machine_id: string,
): Promise<ProgramAccount[]> {
  const source =
    runtime.machine_backends === undefined
      ? runtime.backend_snapshots
      : runtime.machine_catalog(machine_id);
  if (!source) return [];
  const accounts = database.read((sql) =>
    runtime.backend_ids.flatMap((backend_key) =>
      accounts_on_machine(sql, machine_id, backend_key).map((account_id) => ({
        backend_key,
        account_id,
        account_name: account_name_to_show(sql, backend_key, account_id, machine_id),
      })),
    ),
  );
  const found = await Promise.all(
    accounts.map(async ({ backend_key, account_id, account_name }) => {
      const card =
        source.retained(backend_key, account_id) ??
        (await source.snapshot(backend_key, { account_id }).catch(() => null));
      if (!card?.installed || !card.available_models.length) return [];
      if (card.identity?.status === 'unauthenticated') return [];
      return {
        backend_key,
        account_id,
        name: [program_name(runtime, backend_key), account_name].filter(Boolean).join(', '),
        models: card.available_models,
        default_model_id: card.default_model_id,
        efforts: card.reasoning_effort_options,
      };
    }),
  );
  return found.flat();
}
export const program_name = (
  runtime: Pick<BackendHttpRuntime, 'driver_of'>,
  backend_key: string,
): string => runtime.driver_of(backend_key)?.client.label ?? backend_key;

const VOICE_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg', 'audio/wav'];
export async function transcribe_voice_note(
  config: Config,
  saved_keys: SavedKeys,
  bytes: Uint8Array,
  media_type: string,
): Promise<string | null> {
  const api_key = voice_key(saved_keys, config);
  if (api_key === null || !VOICE_TYPES.includes(media_type.split(';', 1)[0]!)) return null;
  return await transcribe_conversation_audio(bytes, {
    base_url: config.voice_transcription_base_url,
    model: config.voice_transcription_model,
    api_key,
    media_type,
    signal: AbortSignal.timeout(VOICE_ANSWER_LIMIT_SECONDS * 1000),
  });
}
