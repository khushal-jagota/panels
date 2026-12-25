import { DEFAULT_LIST_LIMIT } from '../../list_reads/configuration.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { integerQuery, QueryIntegerError, scalarQueries } from '../../list_reads/http.ts';
import { HttpError } from '../../core/http/errors.ts';
import { connection_paths } from '../configuration.ts';
import { open_connector_key } from '../connector/key.ts';
import { MAX_NAME_LENGTH } from './configuration.ts';
import type { CredentialAuthKind, CredentialSecret, CredentialWrite } from './contracts.ts';
import * as actions from './actions.ts';
import * as data from './data.ts';
import { invalid, text } from './logic/validation.ts';
import {
  JsonNumber,
  numeric_kind,
  numeric_value,
  parse_numeric_json,
} from '../../core/http/numeric_json.ts';
import { decode_json_text } from '../../core/http/json_bytes.ts';

function body(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join() !== keys.sort().join()
  )
    throw invalid();
  return value as Record<string, unknown>;
}
export function read_private_body(value: unknown): Record<string, unknown> {
  try {
    const raw = Buffer.isBuffer(value) ? decode_json_text(value) : value;
    const parsed: unknown = typeof raw === 'string' ? parse_numeric_json(raw) : raw;
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      parsed instanceof JsonNumber
    )
      throw invalid();
    return parsed as Record<string, unknown>;
  } catch {
    throw invalid();
  }
}
export function private_body(value: unknown, keys: string[]): Record<string, unknown> {
  return body(read_private_body(value), keys);
}
function secret(value: unknown, kind: CredentialAuthKind): CredentialSecret {
  if (kind === 'bearer') {
    const raw = body(value, ['token']);
    return { kind, token: text(raw.token) };
  }
  if (kind === 'header') {
    const raw = body(value, ['header_name', 'value']);
    return { kind, header_name: text(raw.header_name), value: text(raw.value) };
  }
  if (kind === 'fields') {
    const raw = body(value, ['fields']);
    if (raw.fields === null || typeof raw.fields !== 'object' || Array.isArray(raw.fields))
      throw invalid();
    return { kind, fields: raw.fields as Record<string, string> };
  }
  const raw = body(value, ['username', 'password']);
  return {
    kind,
    username: text(raw.username, undefined, true),
    password: text(raw.password, undefined, true),
  };
}
function revision(value: unknown): number {
  const number = numeric_value(value);
  if (numeric_kind(value) !== 'integer' || number === undefined || number < 1)
    throw invalid('invalid credential revision');
  return number;
}
/** The file of the connections key, which exists after this. */
export function open_key({ database, config, clock }: AreaServices): string {
  const paths = connection_paths(config.db_path);
  open_connector_key(database, paths, clock.nowUnix());
  return paths.key;
}
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  // An error must never reflect a malformed secret.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, raw, done) => {
    done(null, raw);
  });
  const options = () => ({ now: services.clock.nowUnix(), key_path: open_key(services) });
  app.get<{ Querystring: { limit?: string; offset?: string } }>('/credentials', async (request) => {
    const q = scalarQueries(request.query);
    let limit = DEFAULT_LIST_LIMIT;
    let offset = 0;
    const failures: ReturnType<QueryIntegerError['payload']>[] = [];
    for (const key of ['limit', 'offset'] as const) {
      try {
        const value = integerQuery(q[key], key);
        if (value !== undefined) {
          if (key === 'limit') limit = value;
          else offset = value;
        }
      } catch (error) {
        if (error instanceof QueryIntegerError) failures.push(error.payload());
        else throw error;
      }
    }
    if (failures.length) throw new HttpError(422, failures);
    return services.database.read((sql) =>
      data.list_metadata(sql, limit, offset, connection_paths(services.config.db_path).key),
    );
  });
  app.post('/credentials', async (request) => {
    const settings = options();
    const raw = private_body(request.body, ['scheme', 'name', 'auth_kind', 'secret']);
    if (
      raw.scheme !== 'local' ||
      typeof raw.auth_kind !== 'string' ||
      !['bearer', 'header', 'basic', 'fields'].includes(raw.auth_kind)
    )
      throw invalid('unsupported credential type');
    const write: CredentialWrite = {
      reference: { scheme: 'local', name: text(raw.name, MAX_NAME_LENGTH) },
      auth_kind: raw.auth_kind as CredentialAuthKind,
      secret: secret(raw.secret, raw.auth_kind as CredentialAuthKind),
    };
    return services.database.write((tx) =>
      actions.create_credential_in_transaction(tx, write, settings),
    );
  });
  app.put<{ Params: { credential_id: string; name: string } }>(
    '/credentials/:credential_id/values/:name',
    async (request) => {
      const settings = options();
      const raw = private_body(request.body, ['expected_revision', 'value']);
      const { credential_id, name } = request.params;
      return services.database.write((tx) =>
        actions.replace_value(
          tx,
          credential_id,
          { name, value: text(raw.value) },
          revision(raw.expected_revision),
          settings,
        ),
      );
    },
  );
  app.patch<{ Params: { credential_id: string } }>(
    '/credentials/:credential_id',
    async (request) => {
      const raw = private_body(request.body, ['name', 'expected_revision']);
      const name = text(raw.name, MAX_NAME_LENGTH);
      const expected = revision(raw.expected_revision);
      return services.database.write((tx) =>
        actions.rename_credential(
          tx,
          request.params.credential_id,
          name,
          expected,
          services.clock.nowUnix(),
        ),
      );
    },
  );
  app.delete<{ Params: { credential_id: string } }>(
    '/credentials/:credential_id',
    async (request) => {
      services.database.write((tx) => actions.delete_credential(tx, request.params.credential_id));
      return { deleted: true };
    },
  );
};
