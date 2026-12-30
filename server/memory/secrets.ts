import { providers } from './gitleaks.ts';

const REMOVED = '[secret removed]';

function provider_keys(text: string): string {
  const lower = text.toLowerCase();
  const spans: [number, number][] = [];
  for (const [keywords, pattern] of providers) {
    if (!keywords.some((word) => lower.includes(word))) continue;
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

const label =
  /\b(?:[\w-]{1,80}[_-]key|(?:[\w-]{1,80}[_-])?(?:api[ _-]?key|access[ _-]?key|secret[ _-]?key|private[ _-]?key|(?:access|refresh|auth|session|api)[ _-]?token|token|password|passwd|passphrase|pwd|pw|pass|(?:client[ _-]?)?secret))\b/i;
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
export function clean_text(text: string): string {
  let result = text.replace(
    /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----/gi,
    REMOVED,
  );
  result = result
    .replace(/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s<>"'\x60]+/gi, clean_url)
    .replace(/([?&#](?:code|state|key)=)[^&#\s"'<>]{12,}/gi, '$1' + REMOVED)
    .replace(/\b(Bearer|Authorization:[ \t]*Basic)([ \t]+)[\w+./~=-]{8,}/gi, '$1$2' + REMOVED)
    .replace(
      /\b(ak_[\w-]{8,}|(?:sk|pk|rk|whsec|sess)[_-][\w-]{16,}|tskey-[\w-]{12,}|\d{5,16}:A[\w-]{34})/g,
      REMOVED,
    )
    .replace(
      /(\buser[ \t]+\S+[ \t]+pass[ \t]+|(?<![\w.+/@-])[\w.+-]{1,64}@[\w.-]+\.[a-z]{2,}(?:[ \t]*[:|,;/–—-][ \t]*|[ \t]+))([^\s,;]+)/gi,
      (all, prefix, value) => (password(value) ? prefix + REMOVED : all),
    )
    .replace(assignment, assignment_text)
    .replace(
      /((?<!\[)\b(?:(?:password|pw)\s+for\s+(?:[\w.-]+[ \t]+){1,4}is|api[ _-]?key|key|password|pw|passwd|passphrase|token|secret)["'\x60*]*\s+(?:(?:is|was)\s+|for\s+(?:[\w.-]+[ \t]+){0,3}[\w.-]+:\s*)?["'\x60*]*)([^\s"'\x60,;<>]+)/gi,
      (all, prefix, value) => {
        if (/^[a-z]+[.:,?)]$/i.test(value)) return all;
        return literal(value) && (password(value) || /^\d{6,}$|^[\w-]{16,}$/.test(value))
          ? prefix + REMOVED
          : all;
      },
    )
    .replace(
      /(\buse\s+["'\x60]?)([^\s"'\x60,;<>]+)(?=["'\x60]?\s+as\s+(?:the\s+)?password\b)/gi,
      (all, prefix, value) =>
        literal(value) && (password(value) || /^\d{6,}$/.test(value)) ? prefix + REMOVED : all,
    )
    .replace(/\b[A-Za-z0-9_-]{18,}\b/g, (value) =>
      /[a-z]/.test(value) &&
      /[A-Z]/.test(value) &&
      /\d/.test(value) &&
      !/^[a-f0-9]+$|^[a-f0-9-]{36}$/i.test(value)
        ? REMOVED
        : value,
    );
  return provider_keys(result);
}

/** Work records and command arguments are JSON. Keep their shape for the next reader. */
export function clean_record<T>(value: T): T {
  if (typeof value === 'string') return clean_text(value) as T;
  if (Array.isArray(value)) return value.map(clean_record) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      typeof item === 'string' && field_name.test(key) && literal(item)
        ? REMOVED
        : clean_record(item),
    ]),
  ) as T;
}

const writes = new Set([
  'put_page',
  'edit_page',
  'append_page',
  'put_raw_data',
  'add_link',
  'add_tag',
  'add_timeline_entry',
  'remember',
  'correct',
  'forget',
  'revert_version',
  'delete_page',
  'restore_page',
  'takes_add',
  'takes_update',
  'takes_supersede',
  'takes_resolve',
  'takes_scorecard',
  'commit_page_upload',
  'synthesize',
  'capture',
  'fetch',
  'put_pages',
  'begin_page_upload',
  'upload_page_part',
]);
export function clean_write(name: string, input: unknown): unknown {
  if (!writes.has(name)) return input;
  const clean = clean_record(input);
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
