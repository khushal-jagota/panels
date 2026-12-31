import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import type { CommandResult, Invocation } from '../../cli/contracts.ts';
import { emit, fail_validation, send } from '../../cli/http.ts';
import { read_named_file, read_text } from '../../cli/input.ts';
import { is_record } from '../../core/records.ts';
import { MEMORY_PARTS_PATH } from '../../executor/service_calls.ts';
import { parts } from '../transfers.ts';

const AUDIO_TYPES: Record<string, string> = {
  '.webm': 'audio/webm',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};
const PART_CHATS = 20;
const PART_LETTERS = 4_000_000;

async function send_in_parts(inv: Invocation, files: Record<string, string>) {
  let sent;
  for (const json_body of parts(files))
    sent = await send(inv, 'POST', MEMORY_PARTS_PATH, { json_body });
  for (;;) {
    const { result } = await send(inv, 'GET', `${MEMORY_PARTS_PATH}/${sent.work}`);
    if (result) return result;
  }
}
export async function save_voice_note(inv: Invocation): Promise<CommandResult> {
  const { audio, as_json } = inv.values;
  const media_type = audio === null ? undefined : AUDIO_TYPES[extname(audio).toLowerCase()];
  if (audio !== null && !media_type)
    fail_validation(inv, 'the recording must be a .webm, .m4a, .ogg or .wav file');
  const transcript = await read_text(inv, { inline: 'message', label: 'words of the note' });
  const id = inv.values.note_id ?? randomUUID();
  await inv.write_stderr?.(`Note ${id}. To try again, pass --note-id with this ID.\n`);
  const recording =
    audio === null
      ? {}
      : {
          recording: {
            audio: (await readFile(audio)).toString('base64'),
            media_type,
            original: transcript,
          },
        };
  const result = await send_in_parts(inv, {
    voice: JSON.stringify({ id, transcript, ...recording }),
  });
  const { slug, problem, audioMessage } = result;
  const answer = emit(
    { note_id: id, ...result },
    as_json,
    [slug ? `Saved in ${slug}.` : problem, audioMessage].filter(Boolean).join(' '),
  );
  return slug ? answer : { ...answer, exit_code: 1 };
}
/** The first chat goes alone, so that a fault shows before the rest. */
function* chat_parts(chats: readonly { row: object; number: number }[]) {
  let part: { row: object; number: number }[] = [];
  let letters = 0;
  for (const [at, chat] of chats.entries()) {
    const size = JSON.stringify(chat.row).length;
    if (part.length && (at === 1 || part.length === PART_CHATS || letters + size > PART_LETTERS)) {
      yield part;
      part = [];
      letters = 0;
    }
    part.push(chat);
    letters += size;
  }
  if (part.length) yield part;
}
export async function import_old_chats(inv: Invocation): Promise<CommandResult> {
  const { file, save, chats: chosen, as_json } = inv.values;
  let rows: unknown;
  try {
    rows = JSON.parse(await read_named_file(inv, file));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  if (!Array.isArray(rows))
    fail_validation(inv, 'the file must be the conversations.json of an export');
  const all = rows.map((row: unknown, index) => {
    const held = is_record(row) ? row : {};
    const layout = Array.isArray(held.chat_messages)
      ? 'chat_messages'
      : is_record(held.mapping)
        ? 'mapping'
        : null;
    const number = index + 1;
    return {
      row: held,
      number,
      layout,
      title: String(held.title || held.name || `Chat ${number}`),
    };
  });
  const wanted = chosen.length ? all.filter(({ number }) => chosen.includes(number)) : all;
  const readable = wanted.filter(({ layout }) => layout !== null);
  if (new Set(readable.map(({ layout }) => layout)).size !== 1)
    fail_validation(inv, 'choose chats of one provider that have messages');
  const { chat_exports } = await send(inv, 'GET', '/api/memory');
  const { format } = chat_exports[readable[0]!.layout!];
  const total = { pages: 0, unchanged: 0, secrets: 0 };
  const unreadable = wanted.filter(({ layout }) => layout === null).map(({ number }) => number);
  for (const part of chat_parts(readable)) {
    const answer = await send_in_parts(inv, {
      chats: JSON.stringify({ format, chats: part.map(({ row }) => row), save }),
    });
    for (const name of ['pages', 'unchanged', 'secrets'] as const)
      total[name] += Number(answer[name]);
    for (const at of answer.unreadable) unreadable.push(part[Number(at)]!.number);
    await inv.write_stderr?.(`${save ? 'Saved' : 'Checked'} up to chat ${part.at(-1)!.number}.\n`);
  }
  const list = wanted.map(
    ({ number, title }) =>
      `${number}: ${title}${unreadable.includes(number) ? ' (not readable)' : ''}`,
  );
  return emit(
    { ...total, unreadable, saved: save },
    as_json,
    [
      ...list,
      `${total.pages} pages, ${total.unchanged} unchanged, ${total.secrets} secrets removed.`,
      ...(save ? [] : ['Nothing is saved. Pass --save to import these chats.']),
    ].join('\n'),
  );
}
