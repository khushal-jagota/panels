/** The menu and its pages: what the User can do with The Boss beside writing. */
import { owner_time_zone } from '../../../attention/actions.ts';
import { message_content_text, MessageText } from '../../../conversation/message_content.ts';
import type { RunChoice } from '../../../conversation/logic/run_choice.ts';
import { conversation_event_payload_from_canonical_json } from '../../../conversation/record/codec.ts';
import type { ConversationEventKind } from '../../../conversation/events.ts';
import { OWNER } from '../../../core/contracts.ts';
import type { ReadSql } from '../../../core/database/contracts.ts';
import { read_dangerous_mode, write_dangerous_mode } from '../../../dangerous_mode/data.ts';
import { agent_machine_id } from '../../../machines/conversation_machine.ts';
import { list_machines, read_machine } from '../../../machines/data.ts';
import { set_chief_avatar } from '../../../managers/avatars.ts';
import { read_supervisor } from '../../../managers/data.ts';
import {
  AVATAR_CHARACTERS,
  AVATAR_COLOURS,
  AVATAR_EYES,
  current_colour,
  type AvatarCharacter,
  type AvatarColour,
  type AvatarEyes,
} from '../../../managers/logic/avatar.ts';
import { CHIEF_AGENT_KEY, CHIEF_ID, IS_CHIEF_CONVERSATION } from '../../../managers/supervisors.ts';
import { chief_run_choice, reset_agent_conversation } from '../../../runtime/conversation_start.ts';
import { read_operations } from '../../../work_moves/operations.ts';
import type { UsageAccount } from '../../../conversation/backend_usage/accounts.ts';
import { one } from '../../content.ts';
import { current_conversation, next_choice, save_choice } from '../../data.ts';
import type { CardButton, CardField, FormValues, PlaceFile } from '../../place.ts';
import { COMMANDS, type CommandName } from '../../logic/commands.ts';
import { page, run_command, waiting_messages } from '../commands.ts';
import type {
  Answer,
  CardKind,
  CardResult,
  CardServices,
  CardView,
  PageName,
  SourceOf,
} from '../contracts.ts';
import { paragraphs } from '../logic.ts';

interface Page {
  view(id: string | undefined): CardView | Promise<CardView>;
  press?(button_id: string, values: FormValues | null): Promise<Answer>;
  /** Null while the page is open. Without it, a page stays as it is. */
  result?(sql: ReadSql, id: string | undefined): CardResult | null;
}
/** One screen of buttons on a phone. */
const CONVERSATIONS_ON_A_PAGE = 10;
const OLDER = 'older:';

export function page_kind(
  services: CardServices,
  { place_id, command_prefix }: { place_id: string; command_prefix: string },
): CardKind<SourceOf<'page'>> {
  const { database, core, clock, app } = services;
  const said = (text: string, buttons: CardButton[] = [], files: PlaceFile[] = []): CardView => ({
    text,
    files,
    buttons,
    link: null,
    ...(buttons.length ? {} : { ends: true as const }),
  });
  /** What the next message uses. */
  const present = (sql: ReadSql) => {
    const id = current_conversation(sql);
    return (
      next_choice(sql, place_id) ??
      sql.get<RunChoice>(
        'SELECT backend_key,account_id,model,reasoning_effort FROM conversations WHERE conversation_id=?',
        [id],
      ) ??
      chief_run_choice(sql)
    );
  };
  const machine = (sql: ReadSql) => agent_machine_id(sql, { kind: 'chief' });
  const when = (sql: ReadSql, seconds: number) =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: owner_time_zone(sql),
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(seconds * 1000);

  const pages: Record<PageName, Page> = {
    menu: {
      async view() {
        const id = database.read(current_conversation);
        const running = id !== null && (await core.is_running(id));
        return database.read((sql) => {
          const now = present(sql);
          const waiting = id === null ? 0 : waiting_messages(sql, id).length;
          const dangerous = read_dangerous_mode(sql).enabled;
          const { recap } = read_supervisor(sql, CHIEF_ID);
          const lines = [
            `- ${running ? 'Works now' : 'Does not work now'}`,
            `- ${[app.program_name(now.backend_key), now.model, now.reasoning_effort].filter(Boolean).join(', ')}`,
            `- On ${read_machine(sql, machine(sql)).name}`,
            `- Messages that wait: ${waiting}`,
            `- Dangerous mode: ${dangerous ? 'on' : 'off'}`,
          ];
          const names = Object.keys(COMMANDS) as CommandName[];
          return said(
            paragraphs('**The Boss**', recap, lines.join('\n')),
            names.flatMap((name) => {
              const label = COMMANDS[name].button;
              const has_use = name === 'stop' ? running : name === 'waiting' ? waiting > 0 : true;
              return label !== null && has_use ? [{ id: name, label }] : [];
            }),
          );
        });
      },
      press: (button_id) => run_command(services, button_id as 'stop'),
    },
    new: {
      view: () =>
        said(
          '**New conversation**\n\nThis ends the current one. Queued messages will be discarded.',
          [{ id: 'start', label: 'Start a new conversation', look: 'no' }],
        ),
      async press() {
        await reset_agent_conversation(core, database, CHIEF_AGENT_KEY, OWNER);
        return { answered: 'The next message starts a new conversation.' };
      },
    },
    model: {
      async view() {
        const { machine_id, now } = database.read((sql) => ({
          machine_id: machine(sql),
          now: present(sql),
        }));
        const programs = await app.programs(machine_id);
        const line = [app.program_name(now.backend_key), now.model, now.reasoning_effort];
        return said(
          paragraphs(
            '**Model and account**',
            `Now: ${line.filter(Boolean).join(', ')}`,
            !programs.length && 'The machine of The Boss does not say which models it has.',
          ),
          programs.map(({ account_id, name }) => ({ id: account_id, label: name })),
        );
      },
      async press(account_id, values) {
        const programs = await app.programs(database.read(machine));
        const program = programs.find((one) => one.account_id === account_id);
        if (!program) return { notice: 'This account is not there any more.' };
        const now = database.read(present);
        const same = now.backend_key === program.backend_key;
        if (!values) {
          const efforts = [
            ...new Set(
              program.models.flatMap((model) => model.reasoning_effort_options ?? program.efforts),
            ),
          ];
          return {
            form: {
              title: program.name,
              submit: 'Use this',
              fields: [
                choice(
                  'model',
                  'Model',
                  program.models.map(({ model_id, display_name }) => [
                    model_id,
                    `${display_name ?? model_id}${same && model_id === now.model ? ' (now)' : ''}`,
                  ]),
                ),
                ...(efforts.length
                  ? [
                      {
                        ...choice(
                          'effort',
                          'Reasoning',
                          efforts.map((effort) => [effort, effort]),
                        ),
                        optional: true,
                      },
                    ]
                  : []),
              ],
            },
          };
        }
        const model = program.models.find(({ model_id }) => model_id === values.model?.chosen[0]);
        if (!model) return { notice: 'Choose a model.' };
        const effort = values.effort?.chosen[0] ?? null;
        const offered = model.reasoning_effort_options ?? program.efforts;
        const name = model.display_name ?? model.model_id;
        if (effort !== null && !offered.includes(effort))
          return { notice: `${name} takes one of these: ${offered.join(', ') || 'no reasoning'}.` };
        database.write((tx) =>
          save_choice(tx, place_id, {
            backend_key: program.backend_key,
            account_id: program.account_id,
            model: model.model_id,
            reasoning_effort: effort,
          }),
        );
        return {
          answered: `Your next message goes to ${[program.name, name, effort].filter(Boolean).join(', ')}.`,
        };
      },
    },
    history: {
      view(id) {
        const before = Number(id ?? 0);
        return database.read((sql) => {
          const current = current_conversation(sql);
          const all = earlier_conversations(sql, current);
          const shown = all.slice(before, before + CONVERSATIONS_ON_A_PAGE);
          const next = before + shown.length;
          if (!shown.length) return said('There is no earlier conversation.');
          return said('**Earlier conversations**\n\nI send the one that you choose as a file.', [
            ...shown.map(({ conversation_id, created_at }) => ({
              id: conversation_id,
              label: when(sql, created_at),
            })),
            ...(next < all.length ? [{ id: `${OLDER}${next}`, label: 'Older' }] : []),
          ]);
        });
      },
      press: async (id) => ({
        open: [
          id.startsWith(OLDER) ? page('history', id.slice(OLDER.length)) : page('conversation', id),
        ],
      }),
    },
    conversation: {
      view: (id) =>
        database.read((sql) => {
          const { created_at } = sql.get<{ created_at: number }>(
            'SELECT created_at FROM conversations WHERE conversation_id=?',
            [id!],
          )!;
          const title = `Conversation of ${when(sql, created_at)}`;
          const bytes = Buffer.from(`# ${title}\n\n${conversation_text(sql, id!)}`);
          const load = async () => ({ byte_count: bytes.length, bytes: one(bytes) });
          return said(`**${title}**`, [], [{ name: `${title.replace(/[:/]/g, '.')}.md`, load }]);
        }),
    },
    usage: {
      view: () =>
        database.read((sql) => {
          const { accounts } = app.usage(sql);
          const parts = accounts.map((account) =>
            usage_text(app.program_name(account.backend_key), account, (at) =>
              when(sql, at.getTime() / 1000),
            ),
          );
          return said(paragraphs('**Usage**', ...(parts.length ? parts : ['No figures yet.'])), [
            { id: 'refresh', label: 'Refresh' },
          ]);
        }),
      async press() {
        await app.refresh_usage();
        return { answered: 'The new figures come below.', open: [page('usage')] };
      },
    },
    dangerous: {
      view() {
        const { enabled } = database.read(read_dangerous_mode);
        return said(
          paragraphs(
            '**Dangerous mode**',
            enabled
              ? 'It is on. Agents work without an Allow from you.'
              : 'It is off. Agents ask you before an action that needs an Allow.',
          ),
          [enabled ? { id: 'off', label: 'Turn off' } : { id: 'on', label: 'Turn on', look: 'no' }],
        );
      },
      async press(button_id) {
        const enabled = button_id === 'on';
        database.write((tx) => write_dangerous_mode(tx, enabled, clock.nowUnix()));
        await core.apply_program_access().catch((error: unknown) => {
          console.error('dangerous mode settle failed', error);
        });
        return { answered: `Dangerous mode is ${enabled ? 'on' : 'off'}.` };
      },
    },
    machine: {
      view: () =>
        database.read((sql) => {
          const here = machine(sql);
          const others = list_machines(sql).filter(({ machine_id }) => machine_id !== here);
          return said(
            paragraphs(
              '**Move The Boss**',
              `The Boss is on ${read_machine(sql, here).name}.`,
              !others.length && 'There is no other machine.',
            ),
            others.map(({ machine_id, name }) => ({ id: machine_id, label: name })),
          );
        }),
      async press(machine_id) {
        const operation_id = app.move_boss(machine_id);
        return { answered: 'The move started.', open: [page('move', operation_id)] };
      },
    },
    move: {
      view: (id) =>
        database.read((sql) => {
          const { machine_id } = read_operations(sql, id)[0]!;
          const text = `The Boss moves to ${read_machine(sql, machine_id).name}.`;
          return { ...said(text), ends: undefined };
        }),
      result(sql, id) {
        const [operation] = read_operations(sql, id);
        const result = operation?.items[0]?.result;
        if (operation && !result) return null;
        const text = result?.moved
          ? ['The Boss moved.', result.note]
          : ['The Boss did not move.', result?.error];
        return { text: text.filter(Boolean).join(' '), final: true };
      },
    },
    look: {
      view: () =>
        said('**The picture of The Boss**', [{ id: 'change', label: 'Change the picture' }]),
      async press(_button_id, values) {
        const catalog = (keys: readonly string[]) =>
          keys.map((key): [string, string] => [key, in_words(key)]);
        const colours = AVATAR_COLOURS.filter((colour) => current_colour(colour) === colour);
        if (!values)
          return {
            form: {
              title: 'Picture',
              submit: 'Save',
              fields: [
                choice('character', 'Character', catalog(AVATAR_CHARACTERS)),
                choice('eyes', 'Eyes', catalog(AVATAR_EYES)),
                choice('colour', 'Color', catalog(colours)),
              ],
            },
          };
        const [character, eyes, colour] = ['character', 'eyes', 'colour'].map(
          (name) => values[name]!.chosen[0]!,
        );
        database.write((tx) =>
          set_chief_avatar(
            tx,
            { character: character as AvatarCharacter, eyes: eyes as AvatarEyes },
            colour as AvatarColour,
            clock.nowUnix(),
          ),
        );
        return { answered: `New picture: ${in_words(character!)}, ${in_words(eyes!)}.` };
      },
    },
    commands: {
      view() {
        const id = database.read(current_conversation);
        const own = Object.entries(COMMANDS).map(
          ([name, { says }]) => `- \`${command_prefix}${name}\`: ${says}`,
        );
        const catalog =
          id === null ? [] : core.options.store.read_conversation(id)!.composer_catalog;
        const prefix = command_prefix === '/' ? '' : command_prefix;
        const theirs = catalog.map(
          ({ insertion_text, description }) =>
            `- \`${prefix}${insertion_text.trim()}\`${description ? `: ${description}` : ''}`,
        );
        return said(
          paragraphs(
            '**Commands**',
            own.join('\n'),
            theirs.length > 0 && `**Commands of the program**\n\n${theirs.join('\n')}`,
          ),
        );
      },
    },
  };

  return {
    view: async ({ page: name, id }) => pages[name].view(id),
    result: (sql, { page: name, id }) => pages[name].result?.(sql, id) ?? null,
    press: async ({ page: name }, button_id, values) =>
      (await pages[name].press?.(button_id, values)) ?? 'done',
  };
}

const choice = (
  id: string,
  label: string,
  choices: readonly (readonly [string, string])[],
): CardField => ({
  id,
  label,
  choices: choices.map(([value, name]) => ({ id: value, label: name })),
  several: false,
  words: false,
  files: false,
  optional: false,
});
const in_words = (key: string) => key[0]!.toUpperCase() + key.slice(1).replace('-', ' ');

function usage_text(program: string, account: UsageAccount, when: (at: Date) => string): string {
  const { account_label, account_names, plan, windows, failure, observed_at } = account;
  const name = [program, account_names.join(', ') || account_label, plan]
    .filter(Boolean)
    .join(', ');
  const lines = windows.map(
    ({ label, used_percent, resets_at }) =>
      `- ${label}: ${Math.max(0, Math.round(100 - used_percent))}% left${resets_at ? `, new on ${when(resets_at)}` : ''}`,
  );
  return [
    `**${name}**`,
    ...lines,
    ...(failure ? [`- ${failure.detail ?? 'The last read failed.'}`] : []),
    ...(observed_at ? [`- Read on ${when(observed_at)}`] : []),
  ].join('\n');
}

/** Newest first. */
const earlier_conversations = (sql: ReadSql, current: string | null) =>
  sql.all<{ conversation_id: string; created_at: number }>(
    `SELECT conversation_id,created_at FROM conversations
      WHERE ${IS_CHIEF_CONVERSATION} AND conversation_id IS NOT ? ORDER BY rowid DESC`,
    [current],
  );
const READ_BACK = ['prompt', 'message_to_owner', 'agent_message'] satisfies ConversationEventKind[];
/** What the User and The Boss said, oldest first. */
function conversation_text(sql: ReadSql, conversation_id: string): string {
  return sql
    .all<{ kind: ConversationEventKind; payload: string }>(
      `SELECT kind,payload FROM conversation_events INDEXED BY conversation_event_kind
        WHERE conversation_id=? AND kind IN (${READ_BACK.map(() => '?').join(',')}) ORDER BY sequence`,
      [conversation_id, ...READ_BACK],
    )
    .flatMap(({ kind, payload }) => {
      const event = conversation_event_payload_from_canonical_json(kind, payload);
      if (event.kind === 'prompt') {
        if (event.sender?.kind !== 'owner') return [];
      } else if (event.kind !== 'message_to_owner' && event.kind !== 'agent_message') return [];
      const files = event.content.flatMap((piece) =>
        piece instanceof MessageText ? [] : [piece.file_name ?? 'a picture'],
      );
      const by = event.kind === 'prompt' ? 'You' : 'The Boss';
      return [
        paragraphs(
          `**${by}**`,
          message_content_text(event.content).trim(),
          files.length > 0 && `Files: ${files.join(', ')}`,
        ),
      ];
    })
    .join('\n\n');
}
