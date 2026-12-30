export interface VoiceTranscriptionConfiguration {
  readonly base_url: string;
  readonly model: string;
  readonly api_key: string | null;
  /** The type that the browser or app gave the recording. */
  readonly media_type: string;
  readonly signal?: AbortSignal;
}
export interface VoiceTranscriptionRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly file: {
    readonly filename: string;
    readonly contents: Uint8Array;
    readonly media_type: string;
  };
  readonly data: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}
export interface VoiceTranscriptionResponse {
  readonly status_code: number;
  json(): unknown | Promise<unknown>;
}
/** `trimmed` is new Ogg sound. `original` means that the step gave no result, so the recording
 * goes on as it came. `seconds` is the length, when the step learned it. */
export type SilenceTrimResult = { readonly seconds?: number } & (
  | { readonly outcome: 'trimmed'; readonly audio: Uint8Array }
  | { readonly outcome: 'original' | 'silent' | 'unreadable' }
);
export interface VoiceTranscriptionAdapters {
  trim_surrounding_silence(
    audio: Uint8Array,
    options?: { signal?: AbortSignal },
  ): Promise<SilenceTrimResult>;
  http_post(request: VoiceTranscriptionRequest): Promise<VoiceTranscriptionResponse>;
}
export class VoiceTranscriptionUnconfigured extends Error {}
export class VoiceTranscriptionFailed extends Error {}
export class VoiceTranscriptionUnreadable extends Error {}
export class VoiceTranscriptionTransportError extends Error {}
