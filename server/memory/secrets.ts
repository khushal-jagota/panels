import { READING_COMMANDS } from './commands.ts';
import { providers } from './gitleaks.ts';

export const REMOVED = '[secret removed]';

function buildKeywordMatcher(): {
  transitions: Int32Array;
  outputs: (number[] | undefined)[];
} {
  const trie: { next: Map<number, number>; fail: number; providers: number[] }[] = [
    { next: new Map(), fail: 0, providers: [] },
  ];
  for (let p = 0; p < providers.length; p++) {
    for (const word of providers[p]![0]) {
      let state = 0;
      for (let i = 0; i < word.length; i++) {
        const ch = word.charCodeAt(i);
        let next = trie[state]!.next.get(ch);
        if (next === undefined) {
          next = trie.length;
          trie.push({ next: new Map(), fail: 0, providers: [] });
          trie[state]!.next.set(ch, next);
        }
        state = next;
      }
      const list = trie[state]!.providers;
      if (!list.includes(p)) list.push(p);
    }
  }
  const queue: number[] = [];
  for (const child of trie[0]!.next.values()) queue.push(child);
  for (let q = 0; q < queue.length; q++) {
    const state = queue[q]!;
    for (const [ch, child] of trie[state]!.next) {
      let fallback = trie[state]!.fail;
      while (fallback !== 0 && !trie[fallback]!.next.has(ch)) fallback = trie[fallback]!.fail;
      const fail = trie[fallback]!.next.get(ch) ?? 0;
      trie[child]!.fail = fail;
      for (const p of trie[fail]!.providers) {
        if (!trie[child]!.providers.includes(p)) trie[child]!.providers.push(p);
      }
      queue.push(child);
    }
  }
  // Precompute complete ASCII DFA transitions so scanning is one typed-array load per byte.
  const transitions = new Int32Array(trie.length * 128);
  const outputs: (number[] | undefined)[] = new Array(trie.length);
  for (let state = 0; state < trie.length; state++) {
    const row = state * 128;
    const node = trie[state]!;
    if (node.providers.length > 0) outputs[state] = node.providers;
    for (let ch = 0; ch < 128; ch++) {
      let next = node.next.get(ch);
      if (next === undefined) {
        let fallback = node.fail;
        while (fallback !== 0 && !trie[fallback]!.next.has(ch)) fallback = trie[fallback]!.fail;
        next = trie[fallback]!.next.get(ch) ?? 0;
      }
      transitions[row + ch] = next;
    }
  }
  return { transitions, outputs };
}

const KEYWORD_MATCHER = buildKeywordMatcher();

function provider_keys(text: string): string {
  const { transitions, outputs } = KEYWORD_MATCHER;
  let state = 0;
  let matched: Set<number> | null = null;
  for (let i = 0; i < text.length; i++) {
    let ch = text.charCodeAt(i);
    if (ch >= 65 && ch <= 90) ch += 32;
    state = ch < 128 ? transitions[(state << 7) | ch]! : 0;
    const found = outputs[state];
    if (found !== undefined) {
      if (matched === null) matched = new Set();
      for (let j = 0; j < found.length; j++) matched.add(found[j]!);
    }
  }
  if (matched === null) return text;
  const spans: [number, number][] = [];
  for (const index of matched) {
    const pattern = providers[index]![1];
    for (const match of text.matchAll(pattern)) {
      const ranges = match.indices!;
      spans.push(ranges.slice(1).find(Boolean) ?? ranges[0]!);
    }
  }
  if (!spans.length) return text;
  // Some providers have both a short pattern and a longer one with the same start.
  let result = '',
    end = 0;
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    if (from >= end) result += text.slice(end, from) + REMOVED;
    end = Math.max(end, to);
  }
  return result + text.slice(end);
}

const PEM_BEGIN_RE = /-----BEGIN[ A-Z0-9_-]{0,100}?PRIVATE KEY(?: BLOCK)?-----/gi;
const PEM_END_RE = /-----END[ A-Z0-9_-]{0,100}?PRIVATE KEY(?: BLOCK)?-----/gi;

/** Removes PEM private key blocks in linear O(n) time even when BEGIN markers have no matching END. */
function remove_private_key_blocks(text: string): string {
  if (!text.includes('-----BEGIN') && !text.includes('-----begin') && !/-----begin/i.test(text)) {
    return text;
  }
  const ends: Array<{ start: number; end: number }> = [];
  PEM_END_RE.lastIndex = 0;
  for (let m = PEM_END_RE.exec(text); m !== null; m = PEM_END_RE.exec(text)) {
    ends.push({ start: m.index, end: m.index + m[0].length });
  }
  if (!ends.length) return text;

  let out = '';
  let cursor = 0;
  let end_idx = 0;
  PEM_BEGIN_RE.lastIndex = 0;
  for (let m = PEM_BEGIN_RE.exec(text); m !== null; m = PEM_BEGIN_RE.exec(text)) {
    const begin_end = m.index + m[0].length;
    while (end_idx < ends.length && ends[end_idx]!.start < begin_end) end_idx++;
    if (end_idx >= ends.length) break;
    const match_end = ends[end_idx]!.end;
    out += text.slice(cursor, m.index) + REMOVED;
    cursor = match_end;
    PEM_BEGIN_RE.lastIndex = match_end;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

const label =
  /\b(?:[\w-]{1,80}[_-]key|(?:[\w-]{1,80}[_-])?(?:api[ _-]?key|access[ _-]?key|secret[ _-]?key|private[ _-]?key|(?:access|refresh|auth|session|api)[ _-]?token|token|password|passcode|passwd|passphrase|pwd|pw|pass|(?:client[ _-]?)?secret))\b/i;
const field_name = new RegExp('^' + label.source + '$', 'i');
const assignment = new RegExp(
  '(' +
    label.source +
    String.raw`["']?\s*(?::|=(?!=|>)|\bis\b|['’]s\b)\s*)(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"'<>;,]+))`,
  'gi',
);
function literal(value: string): boolean {
  return !/^(?:\[secret|\$\{?[A-Z_][\w]*\}?$|(?:your|insert|replace|example)[_-].*here|process\.env\b|os\.environ\b|(?:getenv|os\.getenv)\(|undefined\b|null\b|true\b|false\b|\*+$)/i.test(
    value,
  );
}
function password(value: string): boolean {
  return value.length >= 8 && /[a-z]/i.test(value) && /[^a-z]/i.test(value);
}
function assignment_text(
  match: string,
  prefix: string,
  double: string | undefined,
  single: string | undefined,
  bare: string | undefined,
  at: number,
  text: string,
): string {
  const suffix = bare?.match(/[.,;)\]]+$/)?.[0] ?? '';
  const value = double ?? single ?? bare!.slice(0, bare!.length - suffix.length);
  if (!literal(value)) return match;
  const named = /[_-]key\b/i.test(prefix);
  if (
    bare &&
    (/^(?:await$|[\w.]+\(|\w+\[|\w+\.[a-z_$][\w.]*$|\/)/.test(value) ||
      (!named &&
        /^[a-z_$][\w$]*$/i.test(value) &&
        /\b(?:let|var|const)\s+$/.test(text.slice(Math.max(0, at - 24), at))))
  )
    return match;
  const long =
    /^[a-z]{16,}$/i.test(value) && !/(?:tion|ment|able|ally|ing|ness|ized|ity)$/i.test(value);
  const assigned =
    !/\bis\s*$/i.test(prefix) &&
    (named || /api[ -]?key|[_-]token\b/i.test(prefix)) &&
    value.length >= 8;
  const quoted = !bare && !/\bis\s*$/i.test(prefix) && !/^(?:pw|pass)\b/i.test(prefix);
  if (!password(value) && !long && !assigned && !quoted) return match;
  return prefix + REMOVED + suffix;
}
const NAMES = String.raw`(?:api|access|secret|private)[ _-]?key|key|token|password|passcode|passwd|passphrase|pwd|pw|pass(?=[^\w\n]{0,8}[:=])|secret`;
const MARKS = String.raw`(?:[ \t*_~"'\x60#>\\]|</?(?:b|strong|i|em|u|mark|code|pre|kbd|samp|span|p|br|div|li|t[drh]|d[td])\b[^<>\n]{0,80}>|&nbsp;){0,20}`;
/** "is", "is now", "was set to", "changed to". */
const SAYS = String.raw`(?:(?:(?:is|was|has[ \t]+been)[ \t]+)?(?:now(?:[ \t]+(?:re)?set[ \t]+to)?|(?:(?:re)?set|changed|updated)[ \t]+to)|is|was)\b`;
const LIST_MARK = String.raw`(?:(?:[-*+•]|\d{1,2}[.)])[ \t]+)?`;
/**
 * A label and its value with formatting between them: marks, a table line, a dash, an arrow, or a new line
 * with a list mark, a quote or a code fence. Settings can also have them as "name" and "value".
 */
const formatted = new RegExp(
  String.raw`(?<![a-z0-9])(${NAMES})(?![a-z0-9])` +
    String.raw`((?:[ \t]+(?:field|value))?(?:[ \t]+for(?:[ \t]+[\w.-]{1,40}){1,4}?)?${MARKS}` +
    String.raw`(?:,?\s{0,40}["'\\]{0,2}value["'\\]{0,2}[ \t]*[:=]` +
    String.raw`|\([^()\n]{1,60}\)${MARKS}(?:[:=]|\b${SAYS})?` +
    String.raw`|(?:${SAYS}[ \t]*)?(?:[:=：→–—|]|[-=]>|-(?=[ \t]))` +
    String.raw`|\b${SAYS}|<(?:td|dd)\b[^<>\n]{0,80}>|>(?=[^\s<>]+</)|(?=\r?\n))` +
    String.raw`(?:${MARKS}(?:\x60{3}\w{0,10}|[|>][+-]?)?[ \t]*\r?\n){0,3}${MARKS}${LIST_MARK}${MARKS}\|?${MARKS})` +
    String.raw`([^\s"'\x60<>|,;]+)`,
  'gi',
);
function formatted_text(
  match: string,
  name: string,
  between: string,
  found: string,
  at: number,
  text: string,
): string {
  const value = found.replace(/[*_~.:)\]}\\]+$/, '');
  // Without formatting it is a plain assignment, and in code its value is often no key.
  if (/^["']?\s*[:=]\s*["']?$/.test(between)) {
    if (!/^key$/i.test(name) || !/^(?=.*\d.*\d)(?=.*[a-z])[a-z0-9]{12,}$/i.test(value))
      return match;
    if (/\b(?:let|var|const)\s+$/.test(text.slice(Math.max(0, at - 24), at))) return match;
  }
  return is_value(name, value)
    ? match.slice(0, name.length + between.length) + REMOVED + found.slice(value.length)
    : match;
}
/** "Key", "token", "secret" and "pass" also have an ordinary meaning, so their value needs a number. */
function is_value(name: string, value: string): boolean {
  if (!literal(value) || /^(?:[\w.]+\(|\w+\[|\w+\.[a-z_$][\w.]*$|\/)/.test(value)) return false;
  if (/^[a-z._~-]+(?:\/[a-z._~-]*)+$/i.test(value)) return false;
  return /key|token|secret|^pass$/i.test(name)
    ? password(value) && /\d/.test(value)
    : password(value) || /^\d{6,}$/.test(value);
}
const column = new RegExp(String.raw`(?<![a-z0-9])(?:${NAMES})s?$`, 'i');
/** A table with a label at the top of a column. */
function clean_table(table: string): string {
  const [head = '', line = '', ...rows] = table.split('\n');
  const names = head.split('|').map((cell) => cell.replace(/[*_\x60\r]/g, '').trim());
  const clean = rows.map((row) =>
    row
      .split('|')
      .map((cell, i) =>
        column.test(names[i] ?? '')
          ? cell.replace(/[^\s*\x60"'<>]+/, (value) =>
              is_value(names[i]!, value) ? REMOVED : value,
            )
          : cell,
      )
      .join('|'),
  );
  return [head, line, ...clean].join('\n');
}
/** "Passwords:" and a list below it, where each line has one value or a name and a value. */
const listed = new RegExp(
  String.raw`(?<![a-z0-9])(${NAMES})s(?![a-z0-9])[ \t*_]*:?[ \t*_]*\r?\n(?:[ \t>]*\r?\n)?(?:[ \t>]*(?:[-*+•]|\d{1,2}[.)])[ \t]+.*(?:\n|$))+`,
  'gi',
);
function clean_list(list: string, name: string): string {
  return list.replace(
    /^([ \t>]*(?:[-*+•]|\d{1,2}[.)])[ \t]+(?:[^\n:=–—]{1,40}(?:[:=–—]|->|→))?[ \t*_\x60"']*)([^\s*\x60"'<>|,;]+)(?=[ \t*_\x60"']*$)/gm,
    (all, start, value) => (is_value(name, value) ? start + REMOVED : all),
  );
}
/** A bold label in small letters, or the name of a variable in brackets after "key". */
function is_label(prefix: string, value: string): boolean {
  return (
    (/[a-z]\s+$/i.test(prefix) &&
      !/\b(?:is|was)\s+$/i.test(prefix) &&
      /^[a-z]{1,15}:\*\*$/.test(value)) ||
    (/\bkey\s+$/i.test(prefix) &&
      /^\((?:[A-Z]+_)+(?:KEY|TOKEN|SECRET|PASSWORD)\)[.:]?$/.test(value))
  );
}
/** Claude names the folder of its session logs after the path of the work. */
function is_log_folder(value: string, before: string): boolean {
  return (
    before.endsWith('/projects/-') &&
    /^(?:home|Users)-/.test(value) &&
    value.split('-').every((part) => /^[a-z]*$/i.test(part) || part.length <= 10)
  );
}
function clean_url(url: string): string {
  const path = url.split(/[?#]/, 1)[0]!.replace(/\/$/, '');
  const last = path.split('/').at(-1)!;
  const sign_in =
    /\/(?:magic[-_]?link|sign[-_]?in|login|callback|oauth2?|auth|reset[-_]?password|verify(?:[-_]?email)?|email[-_]?verification)(?:\/|$)/i.exec(
      path,
    );
  if (
    /[?&#](?:token(?:_hash)?|access_token|refresh_token|id_token|magic_token|auth_token|login_token|session_token|user_code|oobCode|otp|signature|x-amz-signature)=[^&#]+/i.test(
      url,
    ) ||
    /[?&#](?:code|state|key)=[^&#]{12,}/i.test(url) ||
    (sign_in &&
      (/[?&#](?:code|key|ticket|secret|hash)=[^&#]+/i.test(url) ||
        (sign_in[0].endsWith('/') && last.length >= 12 && password(last)) ||
        /\/(?:magic[-_]?link|verify[-_]?email)\/[\w-]{8,}/i.test(path)))
  )
    return REMOVED + (url.match(/[.,;!?)\]]+$/)?.[0] ?? '');
  return url.replace(/\/\/[^/?#@\s:]+:[^/?#@\s]+@/, '//' + REMOVED + '@');
}

const HAS_LABEL_WORD = /(?:key|token|pass|pwd|pw|secret)/i;

export function clean_text(text: string): string {
  let result = remove_private_key_blocks(text);
  if (result.includes('://')) {
    result = result.replace(/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s<>"'\x60]+/gi, clean_url);
  }
  if (result.includes('=')) {
    result = result.replace(/([?&#](?:code|state|key)=)[^&#\s"'<>]{12,}/gi, '$1' + REMOVED);
  }
  if (/bearer|basic/i.test(result)) {
    result = result.replace(
      /\b(Bearer|Authorization:[ \t]*Basic)([ \t]+)[\w+./~=-]{8,}/gi,
      '$1$2' + REMOVED,
    );
  }
  result = result.replace(
    /\b(ak_[\w-]{8,}|(?:sk|pk|rk|whsec|sess)[_-][\w-]{16,}|tskey-[\w-]{12,}|\d{5,16}:A[\w-]{34})/g,
    REMOVED,
  );
  if (result.includes('@') || /pass/i.test(result)) {
    result = result.replace(
      /(\buser[ \t]+\S+[ \t]+pass[ \t]+|(?<![\w.+/@-])[\w.+-]{1,64}@[\w.-]+\.[a-z]{2,}(?:[ \t]*[:|,;/–—-][ \t]*|[ \t]+))([^\s,;]+)/gi,
      (all, prefix, value) => (password(value) ? prefix + REMOVED : all),
    );
  }
  if (HAS_LABEL_WORD.test(result)) {
    if (/\|[ \t]*:?-/.test(result) || /-[ \t]*\|/.test(result))
      result = result.replace(
        /^[^\n|]*\|.*\n[ \t>]*\|?[ \t]*:?-[ \t:|-]*\r?(?:\n.*\|.*)+/gm,
        clean_table,
      );
    result = result
      .replace(listed, clean_list)
      .replace(formatted, formatted_text)
      .replace(assignment, assignment_text)
      .replace(
        /((?<!\[)\b(?:(?:password|pw)\s+for\s+(?:[\w.-]+[ \t]+){1,4}is|api[ _-]?key|key|password|passcode|pw|passwd|passphrase|token|secret)["'\x60*]*\s+(?:(?:is|was)\s+|for\s+(?:[\w.-]+[ \t]+){0,3}[\w.-]+:\s*)?["'\x60*]*)([^\s"'\x60,;<>]+)/gi,
        (all, prefix, value) => {
          if (/^[a-z]+[.:,?)]$/i.test(value) || is_label(prefix, value)) return all;
          return literal(value) && (password(value) || /^\d{6,}$|^[\w-]{16,}$/.test(value))
            ? prefix + REMOVED
            : all;
        },
      );
  }
  if (/password/i.test(result)) {
    result = result.replace(
      /(\buse\s+["'\x60]?)([^\s"'\x60,;<>]+)(?=["'\x60]?\s+as\s+(?:the\s+)?password\b)/gi,
      (all, prefix, value) =>
        literal(value) && (password(value) || /^\d{6,}$/.test(value)) ? prefix + REMOVED : all,
    );
  }
  result = result.replace(/\b[A-Za-z0-9_-]{18,}\b/g, (value, at: number, all: string) =>
    /[a-z]/.test(value) &&
    /[A-Z]/.test(value) &&
    /\d/.test(value) &&
    !/^[a-f0-9]+$|^[a-f0-9-]{36}$/i.test(value) &&
    !is_log_folder(value, all.slice(Math.max(0, at - 11), at))
      ? REMOVED
      : value,
  );
  return provider_keys(result);
}

/** Work records and command arguments are JSON. Keep their shape for the next reader. */
export function clean_record<T>(value: T, clean: (text: string) => string = clean_text): T {
  if (typeof value === 'string') return clean(value) as T;
  if (Array.isArray(value)) return value.map((item) => clean_record(item, clean)) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      typeof item === 'string' && field_name.test(key) && literal(item)
        ? REMOVED
        : clean_record(item, clean),
    ]),
  ) as T;
}

const only_read = new Set(READING_COMMANDS);
/** GBrain gives each answer an ID that looks like a key. */
const ANSWER_ID = /^ans_[0-9A-HJKMNP-TV-Z]{26}$/;
export function clean_write(name: string, input: unknown): unknown {
  if (only_read.has(name)) return input;
  const clean = clean_record(input);
  if (name === 'rate_answer') {
    const { answer_id } = input as { answer_id?: unknown };
    if (typeof answer_id === 'string' && ANSWER_ID.test(answer_id))
      (clean as { answer_id: string }).answer_id = answer_id;
  }
  if (name === 'edit_page') {
    const edits = (input as { edits?: unknown })?.edits;
    if (Array.isArray(edits))
      (clean as { edits: unknown[] }).edits.forEach((edit, i) => {
        if (edit && typeof edit === 'object' && 'old_text' in edit)
          edit.old_text = edits[i].old_text;
      });
  }
  return clean;
}
