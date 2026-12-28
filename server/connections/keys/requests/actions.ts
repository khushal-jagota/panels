import { randomUUID } from 'node:crypto';
import type { Principal, RequestContext } from '../../../core/contracts.ts';
import { PlannerError } from '../../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../../core/database/contracts.ts';
import { numeric_kind, numeric_value } from '../../../core/http/numeric_json.ts';
import type { EventMutation } from '../../../conversation/record/contracts.ts';
import type { CredentialMetadata, CredentialSecret } from '../contracts.ts';
import * as credential_actions from '../actions.ts';
import * as credential_data from '../data.ts';
import { invalid, text } from '../logic/validation.ts';
import type { Vault } from '../../vault.ts';
import * as data from './data.ts';
import { connection_key_requests } from './data.ts';
import { origin_conversation } from '../../../request_cards/origin.ts';
import type {
  CredentialRequestRowBody,
  RequestCredential,
  RequestReplacement,
} from './contracts.ts';
import { validate_request } from './logic/validation.ts';
import { keep_start_key, project_of_key_request } from '../../../cloud_starts/data.ts';

type Result = EventMutation<readonly [CredentialRequestRowBody, string | null]>;
interface OwnerOptions {
  principal: Principal;
  now: number;
}
export { origin_conversation };
export function public_credential(metadata: CredentialMetadata): RequestCredential {
  if (metadata.auth_kind === 'basic') throw invalid('credential authentication type differs');
  return {
    id: metadata.id,
    reference: { scheme: metadata.reference.scheme, name: metadata.reference.name },
    auth_kind: metadata.auth_kind,
    revision: metadata.revision,
  };
}
function stale(metadata: CredentialMetadata): PlannerError {
  return new PlannerError('stale_claim', 'credential changed', { current_credential: metadata });
}
/** Null: the start of a cloud task waits for this key and looks itself, so no agent hears of it. */
function attempt(tx: TransactionSql, body: CredentialRequestRowBody, now: number): string | null {
  if (project_of_key_request(tx, body.request_id) !== null) return null;
  const attempt_id = randomUUID();
  const message = data.encoded({
    credential_request_id: body.request_id,
    outcome: body.state,
    credential_reference: body.credential?.reference ?? null,
  });
  const prompt =
    'API key request result: ' +
    message +
    '. Continue the authorized work with this outcome. ' +
    'A saved value does not prove that a service accepts it.';
  return connection_key_requests.add_attempt(tx, body, {
    attempt_id,
    sender_message_id: 'credential-request:' + attempt_id,
    prompt,
    now,
  });
}
export function create(
  tx: TransactionSql,
  raw: unknown,
  options: {
    ctx: RequestContext;
    now: number;
    vault: Vault;
  },
): Result {
  const origin = origin_conversation(tx, options.ctx);
  const requested = validate_request(raw);
  const request_id = requested.request_id;
  const previous = tx.get<data.CredentialRequestRow>(
    'SELECT * FROM connection_key_requests WHERE request_id=?',
    [request_id],
  );
  if (previous !== undefined) {
    if (
      previous.conversation_id !== origin ||
      previous.requester_kind !== options.ctx.principal.kind ||
      previous.requester_id !== options.ctx.principal.id ||
      previous.request_json !== data.encoded(requested)
    )
      throw invalid('request_id already names a different credential request');
    return { value: [connection_key_requests.read(tx, request_id), null], payloads: [] };
  }
  let replacement: RequestReplacement | null = requested.replacement;
  let credential: RequestCredential | null = null;
  if (replacement !== null) {
    const metadata = credential_data.read_metadata(tx, replacement.credential_id);
    if (metadata.revision !== replacement.revision) throw stale(metadata);
    if (requested.name !== metadata.reference.name || replacement.name !== metadata.reference.name)
      throw invalid('a replacement keeps the current credential name');
    if (metadata.auth_kind !== requested.auth_kind)
      throw invalid('credential authentication type differs');
  } else {
    const existing = credential_data.find_metadata(tx, { scheme: 'local', name: requested.name });
    if (existing !== null) {
      if (existing.auth_kind !== requested.auth_kind)
        throw invalid('credential authentication type differs');
      const saved = credential_data.read_secret(tx, existing, options.vault);
      if (saved === null)
        // The value is lost, so the person gives it again for the same key.
        replacement = {
          credential_id: existing.id,
          name: existing.reference.name,
          revision: existing.revision,
        };
      else {
        if (saved.kind === 'header' && saved.header_name !== requested.header_name)
          throw invalid('saved credential header differs. Request an explicit replacement');
        if (
          saved.kind === 'fields' &&
          Object.keys(saved.fields).sort().join() !==
            requested
              .fields!.map((field) => field.name)
              .sort()
              .join()
        )
          throw invalid('saved credential fields differ. Request an explicit replacement');
        credential = public_credential(existing);
      }
    }
  }
  const body: CredentialRequestRowBody = {
    kind: 'credential_request',
    ...requested,
    replacement,
    state: credential !== null ? 'reused' : 'pending',
    credential,
    delivery: null,
  };
  tx.run(
    `
    INSERT INTO connection_key_requests
      (request_id,conversation_id,requester_kind,requester_id,request_json,body,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)
  `,
    [
      request_id,
      origin,
      options.ctx.principal.kind,
      options.ctx.principal.id,
      data.encoded(requested),
      data.encoded(body),
      options.now,
      options.now,
    ],
  );
  const delivery = credential !== null ? attempt(tx, body, options.now) : null;
  return {
    value: [body, delivery],
    payloads: [connection_key_requests.update(tx, body, options.now)],
  };
}
function requested_secret(body: CredentialRequestRowBody, value: unknown): CredentialSecret {
  if (body.auth_kind === 'bearer') return { kind: 'bearer', token: text(value) };
  if (body.auth_kind === 'header')
    return { kind: 'header', header_name: body.header_name || '', value: text(value) };
  const names = (body.fields ?? []).map((field) => field.name);
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join() !== [...names].sort().join()
  )
    throw invalid('enter every requested field');
  return {
    kind: 'fields',
    fields: Object.fromEntries(
      (body.fields ?? []).map(({ name, file }) => {
        const entered = (value as Record<string, unknown>)[name];
        return [name, !file && typeof entered === 'string' ? entered.trim() : entered];
      }),
    ),
  } as CredentialSecret;
}
export function save(
  tx: TransactionSql,
  request_id: string,
  options: OwnerOptions & {
    name: unknown;
    value: unknown;
    expected_revision: unknown;
    vault: Vault;
  },
): Result {
  const body = connection_key_requests.read(tx, request_id);
  if (body.state !== 'pending') return { value: [body, null], payloads: [] };
  const name = text(options.name, 200).trim();
  const secret = requested_secret(body, options.value);
  const replacement = body.replacement;
  const expected_revision = numeric_value(options.expected_revision);
  if (replacement !== null) {
    const current = credential_data.read_metadata(tx, replacement.credential_id);
    if (
      numeric_kind(options.expected_revision) !== 'integer' ||
      expected_revision !== replacement.revision ||
      current.revision !== expected_revision
    )
      throw stale(current);
    if (name !== replacement.name || current.reference.name !== replacement.name)
      throw invalid('a replacement keeps the current credential name');
  } else if (options.expected_revision !== null)
    throw invalid('new credentials do not have a replacement revision');
  let metadata: CredentialMetadata;
  if (replacement === null) {
    metadata = credential_actions.create_credential(
      tx,
      {
        reference: { scheme: 'local', name },
        auth_kind: body.auth_kind,
        secret,
      },
      options,
    );
    body.state = 'saved';
  } else {
    metadata = credential_actions.replace_credential(
      tx,
      replacement.credential_id,
      secret,
      expected_revision!,
      options,
    );
    body.state = 'replaced';
  }
  body.name = metadata.reference.name;
  body.credential = public_credential(metadata);
  const project_id = project_of_key_request(tx, request_id);
  if (project_id !== null) keep_start_key(tx, project_id, metadata.id);
  const delivery = attempt(tx, body, options.now);
  return {
    value: [body, delivery],
    payloads: [connection_key_requests.update(tx, body, options.now)],
  };
}
export function reject(tx: TransactionSql, request_id: string, options: OwnerOptions): Result {
  const body = connection_key_requests.read(tx, request_id);
  if (body.state !== 'pending') return { value: [body, null], payloads: [] };
  body.state = 'rejected';
  const delivery = attempt(tx, body, options.now);
  return {
    value: [body, delivery],
    payloads: [connection_key_requests.update(tx, body, options.now)],
  };
}
export function review(
  tx: TransactionSql,
  request_id: string,
  options: OwnerOptions,
): EventMutation<CredentialRequestRowBody> {
  const body = connection_key_requests.read(tx, request_id);
  const replacement = body.replacement;
  if (body.state !== 'pending' || replacement === null) return { value: body, payloads: [] };
  const metadata = credential_data.read_metadata(tx, replacement.credential_id);
  if (metadata.auth_kind !== body.auth_kind)
    throw invalid('credential authentication type differs');
  body.replacement = {
    credential_id: metadata.id,
    name: metadata.reference.name,
    revision: metadata.revision,
  };
  body.name = metadata.reference.name;
  return { value: body, payloads: [connection_key_requests.update(tx, body, options.now)] };
}
export function retry(tx: TransactionSql, request_id: string, options: OwnerOptions): Result {
  const body = connection_key_requests.read(tx, request_id);
  if (body.delivery === null || body.delivery.status !== 'refused')
    return { value: [body, null], payloads: [] };
  const delivery = attempt(tx, body, options.now);
  return {
    value: [body, delivery],
    payloads: [connection_key_requests.update(tx, body, options.now)],
  };
}
