/** Sends words of the User through the door that the composer of the app uses. */
import { attachment_send_admission } from '../conversation/attachment_send_admission.ts';
import {
  conversation_message_content,
  delivery_fate_json,
  named_choice,
  type OwnerSendBody,
} from '../conversation/http.ts';
import type { RunChoice } from '../conversation/logic/run_choice.ts';
import { OWNER } from '../core/contracts.ts';
import { run_owner_send, type OwnerSendTarget } from '../message_delivery/owner_sends.ts';
import { send_message } from '../message_delivery/service.ts';
import { new_conversation_id } from '../runtime/conversation_start.ts';
import type { CardServices } from './cards/contracts.ts';
import { one } from './content.ts';
import { keep_files } from './files.ts';
import type { PlaceFile } from './place.ts';

export interface OwnerWords {
  readonly id: string;
  readonly text: string;
  readonly files: readonly PlaceFile[];
  readonly written_at: number;
  readonly to: OwnerSendTarget;
  /** Null for the present conversation. */
  readonly conversation_id: string | null;
  readonly mode: OwnerSendBody['mode'];
  readonly read_through: number;
  readonly finishes?: readonly number[];
  readonly choice?: RunChoice | null;
  readonly reconciles_sequence?: number | null;
  readonly from_place?: string;
}
export async function send_words(services: CardServices, words: OwnerWords): Promise<void> {
  const { database, db_path, core, clock } = services;
  const { to, conversation_id, choice = null, id } = words;
  const target = { kind: to.kind, id: to.id };
  const destination = { ...target, expected_conversation_id: conversation_id };
  const { text: full, files } = await with_spoken_words(services, words);
  const kept = await keep_files(services, destination, files);
  // The User can send files alone, and an empty text is no message.
  const text = full.trim() ? [{ piece: 'text' as const, text: full }] : [];
  const body: OwnerSendBody = {
    conversation_id,
    // Without a value the door marks every message as read.
    owner_read_through_sequence: words.read_through,
    ...(words.finishes ? { owner_finished_sequences: [...words.finishes] } : {}),
    backend_key: choice?.backend_key ?? null,
    ...(choice ? { account_id: choice.account_id } : {}),
    model: choice?.model ?? null,
    reasoning_effort: choice?.reasoning_effort ?? null,
    content: [...text, ...kept],
    sender_label: 'owner',
    mode: words.mode,
    sender_message_id: id,
    sent_at_unix_milliseconds: Math.floor(words.written_at * 1000),
    reconciles_sequence: words.reconciles_sequence ?? null,
    provided_fields: new Set(choice ? ['reasoning_effort'] : []),
  };
  await run_owner_send(database, core, OWNER, target, body, async (_body, recording_receipt) => {
    const admission = attachment_send_admission(
      database,
      db_path,
      body.content,
      id,
      destination,
      target,
      OWNER,
    );
    const delivered = await send_message(
      core,
      database,
      clock,
      { principal: OWNER, conversationId: null },
      to,
      admission !== null
        ? (into) => admission.content(into)
        : async (into) => conversation_message_content(into, body.content),
      body.mode,
      {
        admission,
        conversation_id,
        created_conversation_id: new_conversation_id(),
        named_choice: named_choice(body),
        owner_read_through_sequence: body.owner_read_through_sequence,
        sender_message_id: id,
        sent_at_unix_milliseconds: body.sent_at_unix_milliseconds,
        reconciles_sequence: body.reconciles_sequence,
        from_place: words.from_place,
        recording_receipt,
      },
    );
    return { conversation_id: delivered.conversation_id, ...delivery_fate_json(delivered.fate) };
  });
}
/** A voice note goes to the agent as words, as in the app, and as a file. */
async function with_spoken_words(
  { app }: CardServices,
  { text, files }: OwnerWords,
): Promise<{ text: string; files: PlaceFile[] }> {
  const spoken: string[] = [];
  const loaded: PlaceFile[] = [];
  for (const file of files) {
    if (file.voice === undefined) {
      loaded.push(file);
      continue;
    }
    const { bytes } = await file.load();
    const parts: Uint8Array[] = [];
    for await (const part of bytes) parts.push(part);
    const recording = Buffer.concat(parts);
    loaded.push({
      name: file.name,
      load: async () => ({ byte_count: recording.length, bytes: one(recording) }),
    });
    const words = await app.transcribe(recording, file.voice).catch((error: unknown) => {
      console.error('A voice note got no words', error);
      return null;
    });
    if (words?.trim()) spoken.push(words);
  }
  return { text: [text, ...spoken].filter((part) => part.trim()).join('\n\n'), files: loaded };
}
