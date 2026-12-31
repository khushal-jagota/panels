/** A card that asks for a key. The key goes to the store of saved keys and to no other place. */
import { connection_key_requests } from '../../../connections/keys/requests/data.ts';
import { Vault } from '../../../connections/vault.ts';
import { OWNER, PlannerError } from '../../../core/contracts.ts';
import { visible } from '../../../shared/connection_answers.ts';
import type { CredentialRequestRowBody } from '../../../shared/conversationView.ts';
import type { CardField, FieldValue, FormValues } from '../../place.ts';
import { asker } from '../asker.ts';
import {
  DECLINE,
  NOT_WAITING,
  type CardKind,
  type CardServices,
  type SourceOf,
} from '../contracts.ts';
import { NOT_DELIVERED, paragraphs, RETRY } from '../logic.ts';

const NOT_READ = Symbol();
/** The limit of the app for a key file. */
const MOST_FILE_BYTES = 65_536;
const SETTLED = {
  saved: 'saved',
  replaced: 'replaced',
  reused: 'already saved',
  rejected: 'declined',
};

export function key_kind({
  database,
  db_path,
  clock,
  origin,
  keys,
}: CardServices): CardKind<SourceOf<'credential_request'>> {
  const vault = new Vault(database, db_path, () => clock.nowUnix());
  return {
    async view({ id, conversation_id }) {
      return database.read((sql) => {
        const request = connection_key_requests.read(sql, id);
        return {
          text: paragraphs(
            `**Needs a key** ${asker(sql, conversation_id, origin)}`,
            `${visible(request.name)}, from ${visible(request.provider)}`,
            visible(request.use),
            request.help && `How to get a key: ${visible(request.help)}`,
            request.help_url && visible(request.help_url),
            request.replacement && 'The new key replaces this key everywhere it is used.',
          ),
          files: [],
          buttons: [
            {
              id: 'save',
              label: request.replacement ? 'Replace the key' : 'Give the key',
              look: 'yes',
            },
            DECLINE,
          ],
          link: null,
        };
      });
    },
    result(sql, { id }) {
      if (!sql.get('SELECT 1 FROM connection_key_requests WHERE request_id=?', [id]))
        return NOT_WAITING;
      const { state, name, credential, delivery } = connection_key_requests.read(sql, id);
      if (state === 'pending') return null;
      const text = `${credential?.reference.name ?? name}: ${SETTLED[state]}.`;
      return delivery?.status === 'refused'
        ? { text: paragraphs(text, NOT_DELIVERED), final: false, buttons: [RETRY] }
        : { text, final: delivery?.status !== 'pending' };
    },
    async press({ id }, button_id, values) {
      if (button_id === DECLINE.id) {
        await keys.reject(id, OWNER);
        return 'done';
      }
      if (button_id === RETRY.id) {
        await keys.retry(id, OWNER);
        return 'done';
      }
      const request = database.read((sql) => connection_key_requests.read(sql, id));
      if (!values)
        return { form: { title: 'Give the key', submit: 'Save key', fields: fields_of(request) } };
      const value = await value_of(request, values);
      if (value === NOT_READ) return { notice: 'That file is too large for a key.' };
      try {
        await keys.save(
          id,
          {
            principal: OWNER,
            name: request.replacement?.name ?? (values.name?.words.trim() || request.name),
            value,
            expected_revision: request.replacement?.revision ?? null,
          },
          vault,
        );
        return 'done';
      } catch (error) {
        if (!(error instanceof PlannerError && error.code === 'stale_claim')) throw error;
        await keys.review(id, OWNER);
        return {
          notice:
            'This key changed after the card came, so I did not replace it. Press the button again to replace the present key.',
        };
      }
    },
  };
}
const field = (id: string, label: string, files = false): CardField => ({
  id,
  label,
  choices: [],
  several: false,
  words: true,
  files,
  optional: false,
});
const fields_of = ({ auth_kind, fields, name, replacement }: CredentialRequestRowBody) => [
  ...(auth_kind === 'fields'
    ? (fields ?? []).map((part, index) => field(`f${index}`, part.name, part.file))
    : [field('key', replacement ? 'New key' : 'Key')]),
  ...(replacement ? [] : [{ ...field('name', 'Name of the key'), optional: true, initial: name }]),
];
async function value_of(request: CredentialRequestRowBody, values: FormValues) {
  if (request.auth_kind !== 'fields') return values.key?.words ?? '';
  const entered: Record<string, string> = {};
  for (const [index, { name }] of (request.fields ?? []).entries()) {
    const text = await text_of(values[`f${index}`]);
    if (text === NOT_READ) return NOT_READ;
    entered[name] = text;
  }
  return entered;
}
async function text_of(value: FieldValue | undefined): Promise<string | typeof NOT_READ> {
  const [file] = value?.files ?? [];
  if (!file) return value?.words ?? '';
  const { byte_count, bytes } = await file.load();
  if (byte_count > MOST_FILE_BYTES) return NOT_READ;
  const parts: Uint8Array[] = [];
  for await (const part of bytes) parts.push(part);
  return Buffer.concat(parts).toString('utf8');
}
