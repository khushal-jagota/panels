/** The answers of a connection card, and the words of its request. */
import { personal_reply } from './message_replies.ts';
import type {
  ConnectionCard,
  ConnectionCardPart,
  ConnectionCardRowBody,
} from './conversationView.ts';

// Agent programs use allow_always for both session and permanent choices.
export function sessionAnswer(label: string): string | null {
  switch (label.trim().toLowerCase()) {
    case 'always allow this session':
    case 'allow for the rest of this session':
    case 'approve for the rest of this session':
      return 'Allowed for this session.';
    default:
      return null;
  }
}

export type CardAnswer = 'once' | 'always' | 'everything' | 'allow_command' | 'decline';
export interface CardAnswerChoice {
  value: CardAnswer;
  label: string;
}
export function cardAnswers({ card }: Pick<ConnectionCardRowBody, 'card'>): CardAnswerChoice[] {
  const no: CardAnswerChoice = { value: 'decline', label: 'No' };
  if (card.type === 'command')
    return [
      {
        value: 'allow_command',
        label: card.runs === 'command' ? 'Allow this command' : 'Allow this script',
      },
      no,
    ];
  if (card.type === 'script') return [{ value: 'once', label: 'Allow this script' }, no];
  const once: CardAnswerChoice = { value: 'once', label: 'Allow once' };
  if (card.type !== 'action' || card.tool === null) return [once, no];
  return [
    once,
    { value: 'always', label: 'Always allow' },
    { value: 'everything', label: `Always allow everything in ${card.service_name}` },
    no,
  ];
}

/* The first part stays as it is: an emoji with the characters that belong to it, and line breaks. */
const HIDDEN =
  /(\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?\u200D?|\r\n|[\n\t])|[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;
/** A character that the screen does not show can make one address read as another, so its code stands there. */
export const visible = (text: string): string =>
  text.replace(
    HIDDEN,
    (found: string, keep?: string) =>
      keep ?? `[U+${found.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`,
  );

/** What a tool gets, as lines to read. */
export function requestLines(input: string): Array<{ name: string; value: string }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    parsed = null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return [{ name: 'Request', value: visible(input) }];
  return Object.entries(parsed).map(([key, value]) => ({
    name: visible(
      key
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .replace(/^./, (first) => first.toUpperCase()),
    ),
    value: visible(typeof value === 'string' ? value : JSON.stringify(value, null, 2)),
  }));
}

function words(key: string): string {
  const name = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\bid\b/g, 'ID')
    .replace(/\burl\b/g, 'URL');
  return visible(name.charAt(0).toUpperCase() + name.slice(1));
}

const MONTHS =
  'January February March April May June July August September October November December'.split(
    ' ',
  );
const DATE = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d:\d\d)(:\d\d)?(\.\d+)?(Z|[+-]\d\d:\d\d)?)?$/;
export function say(value: unknown): string {
  if (value === '') return 'Empty';
  const raw = String(value);
  const match = DATE.exec(raw);
  if (!match || !Number.isFinite(Date.parse(raw))) return visible(raw);
  const [, year, month, day, time, seconds, fraction, zone] = match;
  let suffix = '';
  if (zone) {
    const offset =
      zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (+zone.slice(1, 3) * 60 + +zone.slice(4));
    if (offset !== -new Date(raw).getTimezoneOffset())
      suffix = offset ? ' (UTC' + zone.replace(/^([+-])0?(\d+):00$/, '$1$2') + ')' : ' (UTC)';
  }
  const rest = seconds && (seconds !== ':00' || fraction) ? seconds + (fraction ?? '') : '';
  return `${+day} ${MONTHS[+month - 1]} ${year}${time ? ', ' + time + rest + suffix : ''}`;
}

type Pair = [label: string, value: string, date?: string];
function flat(value: unknown, label: string): Pair[] {
  if (Array.isArray(value)) {
    if (!value.length) return [[label, 'Empty']];
    if (value.every((x) => x === null || typeof x !== 'object'))
      return [[label, value.map(say).join(', ')]];
    return value.flatMap((x, i) => flat(x, `${label} ${i + 1}`));
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) return [[label, 'Empty']];
    return entries.flatMap(([key, x]) => {
      const name = words(key) || visible(key) || 'Empty';
      return flat(
        x,
        !label
          ? name
          : /^date(Time)?$/.test(key)
            ? label
            : label + ' ' + name.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase()),
      );
    });
  }
  const date =
    typeof value === 'string' && DATE.test(value) && /(?:Z|[+-]\d\d:\d\d)$/.test(value)
      ? value
      : undefined;
  return [[label, say(value), date]];
}

function lay(pairs: Pair[]): ConnectionCardPart[] {
  const top: ConnectionCardPart[] = [],
    rows: ConnectionCardPart[] = [],
    text: ConnectionCardPart[] = [];
  for (const [label, v, date] of pairs) {
    if (/^(subject|title|summary)$/i.test(label) && v.length <= 90 && !top.length)
      top.push({ strong: v });
    else if (v.includes('\n') || v.length > 90)
      text.push({
        text: v,
        label: /^(body|message|text|content)$/i.test(label) ? '' : label,
        mono: /[{};>]\s*\n/.test(v),
      });
    else
      rows.push({
        row: /^(recipient|to)( email)?$/i.test(label) ? 'To' : label,
        v,
        ...(date && { date }),
      });
  }
  return [...top, ...rows, ...text];
}

function requestTitle(service: string, method: string, endpoint: string): string {
  const segments = endpoint
    .split('?')[0]
    .split('/')
    .filter((x) => x && !/^v\d+(\.\d+|(alpha|beta)\d*)?$/i.test(x));
  const id = (x: string) => /\d/.test(x) || /^(me|self|primary|default)$/i.test(x);
  const name = segments.filter((x) => !id(x)).at(-1);
  const one = segments.length && id(segments.at(-1)!);
  const verb = new Map([
    ['GET', 'Read'],
    ['DELETE', 'Delete'],
    ['PATCH', 'Change'],
    ['PUT', 'Change'],
  ]).get(method);
  const noun =
    name &&
    (one
      ? words(name)
          .replace(/ies$/i, 'y')
          .replace(/(?<!s|u|i)s$/i, '')
      : words(name)
    ).toLowerCase();
  return verb && noun ? visible(`${verb} ${noun}`) : `Send a request to ${service}`;
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const toolName = (service: string, tool: string) =>
  service.startsWith('mcp:') ? visible(tool) : words(tool) || visible(tool);

export function actionRequest(card: Extract<ConnectionCard, { type: 'action' }>): {
  title: string;
  parts: ConnectionCardPart[];
} {
  const input: unknown = JSON.parse(card.input);
  const service = visible(card.service_name);
  if (
    record(input) &&
    card.tool === null &&
    typeof input.method === 'string' &&
    typeof input.endpoint === 'string'
  ) {
    const { method, endpoint, ...rest } = input;
    const pairs: Pair[] = [];
    for (const [k, v] of Object.entries({ query: undefined, body: undefined, ...rest })) {
      if (v === undefined) continue;
      const unwrap = (k === 'query' || k === 'body') && record(v) && Object.keys(v).length;
      pairs.push(...flat(v, unwrap ? '' : words(k) || visible(k) || 'Empty'));
    }
    return {
      title: requestTitle(service, method, endpoint),
      parts: [{ code: visible(method + ' ' + endpoint) }, ...lay(pairs)],
    };
  }
  if (
    card.done_by !== 'connector' &&
    record(input) &&
    typeof input.repository === 'string' &&
    Array.isArray(input.changes) &&
    input.changes.length &&
    input.changes.every((c) => record(c) && typeof c.ref === 'string')
  ) {
    const { repository, changes, ...rest } = input;
    const parts: ConnectionCardPart[] = changes.map(({ ref, after }) => ({
      row: visible(ref.replace(/^refs\/heads\//, '')),
      v: after === null ? 'Deleted' : 'New commits',
    }));
    return {
      title: 'Push to ' + visible(repository),
      parts: [...parts, ...lay(Object.entries(rest).flatMap(([k, v]) => flat(v, words(k))))],
    };
  }
  const title =
    card.tool === null ? 'Send a request to ' + service : toolName(card.service, card.tool);
  return {
    title,
    parts:
      record(input) && !Object.keys(input).length
        ? []
        : lay(flat(input, record(input) ? '' : 'Request')),
  };
}

const permission = { none: 'No permissions', changes: 'Ask before changes', custom: 'Custom' };
export function cardParts(card: ConnectionCard): ConnectionCardPart[] {
  switch (card.type) {
    case 'action':
      return personal_reply(card) ? [] : actionRequest(card).parts;
    case 'command':
      return [
        ...card.accounts.map((account) => ({
          service_id: account.service,
          row: visible(account.service_name),
          v: visible(account.account_name ?? account.account_id),
        })),
        ...card.secret_names.map((name) => ({ row: visible(name), v: 'Key' })),
        { code: visible(card.text) },
      ];
    case 'subagent_ask':
      return card.detail ? [{ code: visible(card.detail) }] : [];
    case 'permission_change':
      return [
        ...(card.before !== card.after || !card.tools.length
          ? [{ row: 'Account', v: permission[card.before] + ' → ' + permission[card.after] }]
          : []),
        ...card.tools.map(({ tool, before, after }) => ({
          row: toolName(card.service, tool),
          v: (before ? words(before) : 'Default') + ' → ' + words(after),
        })),
      ];
    default:
      return [];
  }
}
