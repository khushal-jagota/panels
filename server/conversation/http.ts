import { is_record as object } from '../core/records.ts';
import type { FastifyReply } from 'fastify';
import { HttpError } from '../core/http/errors.ts';
import type { AttachmentSendAdmission } from './attachment_send_admission.ts';
import {
  MessageText,
  media_size_from,
  type MediaSize,
  type MessageContent,
} from './message_content.ts';
import {
  DEFAULT_DELIVERY_MODE,
  PromptDeliveryStarted,
  PromptDeliveryQueued,
  PromptDeliveryInjected,
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
  require_conversation_backend_key,
} from './contracts.ts';
import type { ProposalStage } from '../proposal_editor/contracts.ts';
import type { AnsweredPage } from './message_pages/data.ts';
import type { NamedChoice } from './logic/run_choice.ts';
import type { AttachmentUploadError } from './attachment_uploads/contracts.ts';

// iPhone build 36 reads error.message for refusals and treats a plain 503 as temporary.
export class UploadHttpError extends HttpError {
  constructor(error: AttachmentUploadError) {
    super(error.status_code, error.message);
  }
  override toPayload() {
    const body = super.toPayload();
    if (![409, 413, 507].includes(this.statusCode)) return body;
    return { ...body, error: { message: this.message } };
  }
}

export type SentPiece =
  | {
      piece: 'text';
      text: string;
    }
  | SentUploadPiece;
export type SentUploadPiece = {
  piece: 'attachment_upload';
  upload_id: string;
  /** Set by the home when it places an agent’s picture. */
  caption?: string;
  width?: number;
  height?: number;
};
const SENT_UPLOAD_PIECE_KEYS = ['piece', 'upload_id', 'width', 'height'];
export function refuse_inline_files(content: unknown): void {
  if (
    Array.isArray(content) &&
    content.some((piece) => object(piece) && (piece.piece === 'image' || piece.piece === 'file'))
  )
    throw new HttpError(422, 'This file was sent in an old way. Attach it again.');
}
export function sent_upload_piece(value: unknown): SentUploadPiece | null {
  if (!object(value)) return null;
  if (value.piece !== 'attachment_upload') return null;
  if (typeof value.upload_id !== 'string') return null;
  if (!Object.keys(value).every((key) => SENT_UPLOAD_PIECE_KEYS.includes(key))) return null;
  const sized = 'width' in value || 'height' in value;
  const size = media_size_from(value);
  if (sized && size === null) return null;
  return { piece: value.piece, upload_id: value.upload_id, ...(size ?? {}) } as SentUploadPiece;
}
export function sent_upload_size(piece: SentUploadPiece): MediaSize | null {
  return media_size_from(piece as unknown as Record<string, unknown>);
}
export interface OwnerSendBody {
  conversation_id: string | null;
  owner_read_through_sequence: number | null;
  /** The messages that this reply answers, also when an older one still waits. */
  owner_finished_sequences?: number[];
  backend_key: string | null;
  /** Absent, not null, when the client named none: a repeated send compares this record. */
  account_id?: string | null;
  model: string | null;
  reasoning_effort: string | null;
  content: SentPiece[];
  sender_label: string;
  mode: 'queue' | 'send_now' | 'steer';
  sender_message_id: string | null;
  sent_at_unix_milliseconds: number | null;
  reconciles_sequence: number | null;
  /** The stage whose proposal the User was editing, for a message from the proposal editor. */
  proposal_stage?: ProposalStage;
  /** The name on the alert that the User answered, for a reply from an iPhone notification. */
  notification_name?: string;
  /** The live page that this message answers. */
  answers_page?: AnsweredPage;
  answers_pages?: AnsweredPage[];
  provided_fields: Set<string>;
}
function answered_page(value: unknown): AnsweredPage | null {
  if (!object(value) || !Array.isArray(value.fields)) return null;
  const { sequence, place, fields } = value;
  const is_count = (one: unknown): one is number =>
    Number.isSafeInteger(one) && (one as number) >= 0;
  const are_fields = fields.every(
    (field) =>
      Array.isArray(field) &&
      field.length === 2 &&
      typeof field[0] === 'string' &&
      Array.isArray(field[1]) &&
      field[1].every((one: unknown) => typeof one === 'string'),
  );
  return is_count(sequence) && is_count(place) && are_fields ? { sequence, place, fields } : null;
}
export function named_choice(body: OwnerSendBody): NamedChoice {
  return {
    backend_key:
      body.backend_key === null ? null : require_conversation_backend_key(body.backend_key),
    account_id: body.account_id,
    model: body.model,
    reasoning_effort: body.provided_fields.has('reasoning_effort')
      ? body.reasoning_effort
      : undefined,
  };
}
interface ValidationIssue {
  type: string;
  loc: (string | number)[];
  msg: string;
  input: unknown;
  ctx?: unknown;
}
export function parse_owner_send_body(
  raw: unknown,
  reply: FastifyReply,
  validation_fields: {
    model?: 'model_change';
    reasoning_effort?: 'reasoning_effort_change';
    original_body?: Record<string, unknown>;
  } = {},
): OwnerSendBody | null {
  const errors: ValidationIssue[] = [];
  const add = (
    type: string,
    path: (string | number)[],
    msg: string,
    input: unknown,
    ctx?: unknown,
  ) => {
    errors.push({
      type,
      loc: [
        'body',
        ...path.map((name, index) =>
          index === 0 && name === 'model'
            ? (validation_fields.model ?? name)
            : index === 0 && name === 'reasoning_effort'
              ? (validation_fields.reasoning_effort ?? name)
              : name,
        ),
      ],
      msg,
      input: input === raw ? (validation_fields.original_body ?? input) : input,
      ...(ctx === undefined ? {} : { ctx }),
    });
  };
  if (!object(raw)) {
    add(
      'model_attributes_type',
      [],
      'Input should be a valid dictionary or object to extract fields from',
      raw,
    );
    reply.code(422).send({ detail: errors });
    return null;
  }
  const text = (
    fields: Record<string, unknown>,
    key: string,
    path: (string | number)[] = [],
    nullable = false,
    required = false,
  ): string | null => {
    if (!(key in fields)) {
      if (required) add('missing', [...path, key], 'Field required', fields);
      return null;
    }
    const value = fields[key];
    if (nullable && value === null) return null;
    if (typeof value !== 'string') {
      add('string_type', [...path, key], 'Input should be a valid string', value);
      return null;
    }
    return value;
  };
  const integer = (key: string, minimum?: number): number | null => {
    if (raw[key] == null) return null;
    const value = raw[key];
    const number =
      typeof value === 'boolean'
        ? Number(value)
        : typeof value === 'string' && /^[+-]?[0-9]+(?:\.0+)?$/.test(value.trim())
          ? Number(value)
          : value;
    if (typeof number !== 'number' || !Number.isInteger(number)) {
      const type =
        typeof value === 'string'
          ? 'int_parsing'
          : typeof value === 'number'
            ? 'int_from_float'
            : 'int_type';
      add(
        type,
        [key],
        type === 'int_parsing'
          ? 'Input should be a valid integer, unable to parse string as an integer'
          : type === 'int_from_float'
            ? 'Input should be a valid integer, got a number with a fractional part'
            : 'Input should be a valid integer',
        value,
      );
      return null;
    }
    if (minimum !== undefined && number < minimum)
      add(
        'greater_than_equal',
        [key],
        `Input should be greater than or equal to ${minimum}`,
        value,
        { ge: minimum },
      );
    return number;
  };
  const conversation_id = text(raw, 'conversation_id', [], true);
  const owner_read_through_sequence = integer('owner_read_through_sequence', 0);
  const owner_finished_sequences = raw.owner_finished_sequences as number[] | undefined;
  if (
    owner_finished_sequences !== undefined &&
    !(
      Array.isArray(owner_finished_sequences) &&
      owner_finished_sequences.every((sequence) => Number.isSafeInteger(sequence))
    )
  )
    add(
      'list_type',
      ['owner_finished_sequences'],
      'Input should be a list of integers',
      owner_finished_sequences,
    );
  const backend_key = text(raw, 'backend_key', [], true);
  const account_id = text(raw, 'account_id', [], true);
  const model = text(raw, 'model', [], true);
  const reasoning_effort = text(raw, 'reasoning_effort', [], true);
  refuse_inline_files(raw.content);
  const content: SentPiece[] = [];
  if (!('content' in raw)) add('missing', ['content'], 'Field required', raw);
  else if (!Array.isArray(raw.content))
    add('list_type', ['content'], 'Input should be a valid list', raw.content);
  else
    for (const [index, value] of raw.content.entries()) {
      const variants = [
        ['text', 'SentTextPiece'],
        ['attachment_upload', 'SentAttachmentUploadPiece'],
      ] as const;
      if (object(value) && value.piece === 'text' && typeof value.text === 'string') {
        content.push({ piece: 'text', text: value.text });
        continue;
      }
      const upload = sent_upload_piece(value);
      if (upload) {
        content.push(upload);
        continue;
      }
      for (const [tag, label] of variants) {
        const path = ['content', index, label];
        if (!object(value)) {
          add(
            'model_attributes_type',
            path,
            'Input should be a valid dictionary or object to extract fields from',
            value,
          );
          continue;
        }
        if (!('piece' in value)) add('missing', [...path, 'piece'], 'Field required', value);
        else if (value.piece !== tag)
          add('literal_error', [...path, 'piece'], `Input should be '${tag}'`, value.piece, {
            expected: `'${tag}'`,
          });
        if (tag === 'text') text(value, 'text', path, false, true);
        else {
          text(value, 'upload_id', path, false, true);
          for (const key of Object.keys(value))
            if (!SENT_UPLOAD_PIECE_KEYS.includes(key))
              add('extra_forbidden', [...path, key], 'Extra inputs are not permitted', value[key]);
          if (('width' in value || 'height' in value) && media_size_from(value) === null)
            add(
              'value_error',
              [...path, 'width'],
              'Width and height must both be whole pixels from 1 to 100000',
              value.width,
            );
        }
      }
    }
  const sender_label = text(raw, 'sender_label', [], false, true);
  const mode = 'mode' in raw ? raw.mode : DEFAULT_DELIVERY_MODE;
  if (!['queue', 'send_now', 'steer'].includes(String(mode)))
    add('enum', ['mode'], "Input should be 'queue', 'send_now' or 'steer'", mode, {
      expected: "'queue', 'send_now' or 'steer'",
    });
  const sender_message_id = text(raw, 'sender_message_id', [], true);
  const sent_at_unix_milliseconds = integer('sent_at_unix_milliseconds');
  const reconciles_sequence = integer('reconciles_sequence', 0);
  const notification_name = text(raw, 'notification_name');
  const place = raw.proposal_stage;
  const proposal_stage = object(place) && {
    worker_type: text(place, 'worker_type', ['proposal_stage'], false, true)!,
    stage: text(place, 'stage', ['proposal_stage'], false, true)!,
  };
  const answers_pages = Array.isArray(raw.answers_pages)
    ? raw.answers_pages.map(answered_page)
    : [];
  if (
    raw.answers_pages !== undefined &&
    (raw.answers_page !== undefined ||
      !answers_pages.length ||
      answers_pages.includes(null) ||
      new Set(answers_pages.map((page) => page && page.sequence + ':' + page.place)).size !==
        answers_pages.length)
  )
    add(
      'value_error',
      ['answers_pages'],
      'Input should name distinct pages and their answers',
      raw.answers_pages,
    );
  const answers_page = answered_page(raw.answers_page);
  if (raw.answers_page !== undefined && answers_page === null)
    add(
      'value_error',
      ['answers_page'],
      'Input should name a page and its answers',
      raw.answers_page,
    );
  if (errors.length) {
    reply.code(422).send({ detail: errors });
    return null;
  }
  return {
    conversation_id,
    owner_read_through_sequence,
    ...(owner_finished_sequences && { owner_finished_sequences }),
    backend_key,
    ...('account_id' in raw && { account_id }),
    model,
    reasoning_effort,
    content,
    sender_label: sender_label!,
    mode: mode as OwnerSendBody['mode'],
    sender_message_id,
    sent_at_unix_milliseconds,
    reconciles_sequence,
    ...(proposal_stage && { proposal_stage }),
    ...(notification_name && { notification_name }),
    ...(answers_page && { answers_page }),
    ...(answers_pages.length && { answers_pages: answers_pages as AnsweredPage[] }),
    provided_fields: new Set(Object.keys(raw)),
  };
}
export function conversation_message_content(
  conversation_id: string,
  sent: SentPiece[],
  admission?: Pick<AttachmentSendAdmission, 'adopt'>,
): MessageContent {
  return sent.map((piece) => {
    if (piece.piece === 'text') return new MessageText({ text: piece.text });
    if (!admission) throw new HttpError(422, 'an upload requires send admission');
    return admission.adopt(
      piece.upload_id,
      conversation_id,
      sent_upload_size(piece),
      piece.caption,
    );
  });
}
export function delivery_fate_json(fate: unknown): Record<string, unknown> {
  if (fate instanceof PromptDeliveryStarted) return { fate: 'started' };
  if (fate instanceof PromptDeliveryQueued)
    return { fate: 'queued', queue_position: fate.queue_position };
  if (fate instanceof PromptDeliveryInjected) return { fate: 'injected' };
  if (fate instanceof PromptDeliveryRefused)
    return { fate: 'refused', refusal_reason: fate.refusal_reason };
  if (fate instanceof PromptDeliverySuppressed) return { fate: 'suppressed', reason: fate.reason };
  if (fate instanceof PromptDeliveryUncertain) return { fate: 'uncertain' };
  throw new Error('unknown delivery fate');
}
