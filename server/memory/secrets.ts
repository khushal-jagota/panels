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

const PEM_BEGIN_RE = /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----/gi;
const PEM_END_RE = /-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----/gi;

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
  /\b(?:[\w-]{1,80}[_-]key|(?:[\w-]{1,80}[_-])?(?:api[ _-]?key|access[ _-]?key|secret[ _-]?key|private[ _-]?key|(?:access|refresh|auth|session|api)[ _-]?token|token|password|passwd|passphrase|pwd|pw|pass|(?:client[ _-]?)?secret))\b/i;
const field_name = new RegExp('^' + label.source + '$', 'i');
const assignment = new RegExp(
  '(' +
    label.source +
    String.raw`["']?\s{0,16}(?::|=(?!=|>)|\bis\b|['’]s\b)\s{0,16})(?:"([^"\n]{1,512})"|'([^'\n]{1,512})'|([^\s"'<>;,]{1,512}))`,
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
function clean_text_body(text: string): string {
  const result = text
    .replace(/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s<>"'\x60]{1,2048}/gi, clean_url)
    .replace(/([?&#](?:code|state|key)=)[^&#\s"'<>]{12,512}/gi, '$1' + REMOVED)
    .replace(
      /\b(Bearer|Authorization:[ \t]{0,8}Basic)([ \t]{1,16})[\w+./~=-]{8,2048}/gi,
      '$1$2' + REMOVED,
    )
    .replace(
      /\b(ak_[\w-]{8,256}|(?:sk|pk|rk|whsec|sess)[_-][\w-]{16,256}|tskey-[\w-]{12,256}|\d{5,16}:A[\w-]{34})/g,
      REMOVED,
    )
    .replace(
      /(\buser[ \t]{1,16}\S{1,128}[ \t]{1,16}pass[ \t]{1,16}|(?<![\w.+/@-])[\w.+-]{1,64}@(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}(?:[ \t]{0,8}[:|,;/–—-][ \t]{0,8}|[ \t]{1,16}))([^\s,;]{1,256})/gi,
      (all, prefix, value) => (password(value) ? prefix + REMOVED : all),
    )
    .replace(assignment, assignment_text)
    .replace(
      /((?<!\[)\b(?:(?:password|pw)\s{1,8}for\s{1,8}(?:[\w.-]{1,64}[ \t]{1,8}){1,4}is|api[ _-]?key|key|password|pw|passwd|passphrase|token|secret)["'\x60*]{0,6}\s{1,16}(?:(?:is|was)\s{1,16}|for\s{1,8}(?:[\w.-]{1,64}[ \t]{1,8}){0,3}[\w.-]{1,64}:\s{0,16})?["'\x60*]{0,6})([^\s"'\x60,;<>]{1,256})/gi,
      (all, prefix, value) => {
        if (/^[a-z]+[.:,?)]$/i.test(value)) return all;
        return literal(value) && (password(value) || /^\d{6,}$|^[\w-]{16,}$/.test(value))
          ? prefix + REMOVED
          : all;
      },
    )
    .replace(
      /(\buse\s{1,16}["'\x60]?)([^\s"'\x60,;<>]{1,256})(?=["'\x60]?\s{1,16}as\s{1,16}(?:the\s{1,16})?password\b)/gi,
      (all, prefix, value) =>
        literal(value) && (password(value) || /^\d{6,}$/.test(value)) ? prefix + REMOVED : all,
    )
    .replace(/\b[A-Za-z0-9_-]{18,512}\b/g, (value) =>
      /[a-z]/.test(value) &&
      /[A-Z]/.test(value) &&
      /\d/.test(value) &&
      !/^[a-f0-9]+$|^[a-f0-9-]{36}$/i.test(value)
        ? REMOVED
        : value,
    );
  return provider_keys(result);
}

export function clean_text(text: string): string {
  return clean_text_body(remove_private_key_blocks(text));
}

const ASYNC_CLEAN_CHUNK = 64 * 1024;

/**
 * Yields to the event loop between 64 KB chunks so large fetched web pages never freeze the server
 * while preserving the same redactions as `clean_text`.
 */
export async function clean_text_async(text: string): Promise<string> {
  if (text.length <= ASYNC_CLEAN_CHUNK) return clean_text(text);
  const without_pems = remove_private_key_blocks(text);
  if (without_pems.length <= ASYNC_CLEAN_CHUNK) return clean_text_body(without_pems);
  const parts: string[] = [];
  let pos = 0;
  while (pos < without_pems.length) {
    let end = Math.min(pos + ASYNC_CLEAN_CHUNK, without_pems.length);
    if (end < without_pems.length) {
      // Split at whitespace/newline outside an `=` or `:` assignment continuation.
      let cut = without_pems.lastIndexOf('\n', end);
      while (cut > pos + 4096 && /[=:]\s*$/.test(without_pems.slice(Math.max(pos, cut - 4), cut))) {
        cut = without_pems.lastIndexOf('\n', cut - 1);
      }
      if (cut <= pos + 4096) {
        const sp = without_pems.lastIndexOf(' ', end);
        if (sp > pos + 4096) cut = sp + 1;
      } else {
        cut += 1;
      }
      if (cut > pos) end = cut;
    }
    parts.push(clean_text_body(without_pems.slice(pos, end)));
    pos = end;
    if (pos < without_pems.length) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  return parts.join('');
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
