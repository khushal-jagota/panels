const REMOVED = '[secret removed]';

// Provider patterns adapted from Gitleaks v8.28.0, config/gitleaks.toml (see THIRD_PARTY_NOTICES.md).
// Match the value without consuming adjacent punctuation in prose.
const providers = [
  /gh[pousr]_[0-9a-zA-Z]{36}|github_pat_\w{82}|glpat-[\w-]{20}/g,
  /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b|\bAIza[\w-]{35}/g,
  /\bsk-(?:ant-|proj-|svcacct-|admin-)?[\w-]{20,}/g,
  /\b(?:sk|rk)_(?:test|live|prod)_[a-zA-Z0-9]{10,99}|\bnpm_[a-zA-Z0-9]{36}/g,
  /xoxb-\d{10,13}-\d{10,13}[a-zA-Z0-9-]*|xox[pe](?:-\d{10,13}){3}-[a-zA-Z0-9-]{28,34}/g,
  /\bSG\.[a-zA-Z0-9=_.-]{66}|\bhf_\w{34}|\bpypi-AgEIcHlwaS5vcmc[\w-]{50,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g,
];
const label =
  /\b(?:[\w-]{1,80}[_-])?(?:api[ _-]?key|access[ _-]?key|secret[ _-]?key|private[ _-]?key|(?:access|refresh|auth|session|api)[ _-]?token|token|password|passwd|passphrase|pwd|(?:client[ _-]?)?secret)\b/i;
const field_name = new RegExp('^' + label.source + '$', 'i');
const assignment = new RegExp(
  '(' +
    label.source +
    String.raw`["']?\s*(?::|=(?!=|>)|\bis\b)\s*)(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"'<>;,]+))`,
  'gi',
);
function literal(value: string): boolean {
  return !/^(?:\[secret removed\]|\[secret$|\$\{?[A-Z_][\w]*\}?$|process\.env\b|os\.environ\b|(?:getenv|os\.getenv)\(|undefined\b|null\b|true\b|false\b|\*+$)/i.test(
    value,
  );
}
export function clean_text(text: string): string {
  let result = text.replace(
    /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----/gi,
    REMOVED,
  );
  result = result.replace(/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s<>"'\x60]+/gi, (url) => {
    if (
      /[?&#](?:token(?:_hash)?|access_token|refresh_token|magic_link|login_token|session_token|id_token|magic_token|auth_token|oobCode|otp|signature|x-amz-signature)=.+|\/(?:magic[-_]?link|sign[-_]?in|login|callback|oauth2?|auth|reset[-_]?password|verify)(?:\/[^/?#]+|[?#].*?\b(?:code|key|ticket|secret|hash)=.+)/i.test(
        url,
      )
    )
      return REMOVED + (url.match(/[.,;!?)\]]+$/)?.[0] ?? '');
    return url.replace(/\/\/[^/?#@\s]+:[^/?#@\s]+@/, '//' + REMOVED + '@');
  });
  result = result.replace(
    /\b(Bearer|Authorization:[ \t]*Basic)([ \t]+)[\w+./~=-]{8,}/gi,
    '$1$2' + REMOVED,
  );
  result = result.replace(
    /\b((?:pin|(?:one[- ]time|sign[- ]in|verification|login) code|otp)\s*(?:is|:|=)\s*)\d{3,8}(?:[ -]\d{3,4})?\b/gi,
    '$1' + REMOVED,
  );
  result = result.replace(assignment, (match, prefix, double, single, bare) => {
    const value = double ?? single ?? bare;
    if (
      !literal(value) ||
      (bare &&
        /\bis\s*$/i.test(prefix) &&
        /^(?:a|an|the|not|missing|required|wrong|incorrect|invalid|empty|optional|too|stored|set|expired|in|on|for|never)\b/i.test(
          value,
        ))
    )
      return match;
    return prefix + REMOVED + (bare?.match(/[.,;)\]]+$/)?.[0] ?? '');
  });
  for (const pattern of providers) result = result.replace(pattern, REMOVED);
  return result;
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
