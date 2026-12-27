/** Takes logins and keys out of old text, before a model or a page gets it. */
const MARK = '[a key was here]';
const SHAPES: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk|whsec|sess)[-_][A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_\w{20,}|\bglpat-[\w-]{16,}/g,
  /\bxox[a-z]-[\w-]{10,}|\bxapp-[\w-]{10,}/g,
  /\bAIza[\w-]{30,}|\bya29\.[\w-]{20,}|\bGOCSPX-[\w-]{16,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\beyJ[\w-]{10,}\.[\w-]{10,}(?:\.[\w-]*)?/g,
  /\b(?:npm|hf|jina|pypi|dop_v1|shpat|re|phc|phx|lin_api|ntn|secret|gbrain|tskey|cfut|vcp|sbp)[-_](?=[\w-]*\d)[A-Za-z0-9_-]{20,}/g,
  /\b\d{8,10}:AA[\w-]{30,}/g,
  /\bak_[A-Za-z0-9_-]{16,}/g,
];
/** The part before the value stays, so that the sentence can be read. */
const NAMED: readonly RegExp[] = [
  /(\b[a-z][a-z+]*:\/\/[^\s:/@"'<>]+:)([^\s@/"'<>]{3,})(?=@)/gi,
  /(\bBearer\s+)([\w.~+/-]{16,}=*)/gi,
  // A key or a password that stands after its name with only a space.
  /((?:\bpass(?:word|wd|phrase|code)|\bkey|\btoken|\bsecret)["'`*]*\s+(?:is\s+)?["'`*]*)((?=[^\s"'`]*\d)(?=[^\s"'`]*[a-z])(?=[^\s"'`]*[A-Z])[\w.~!@#$%^&*+=-]{10,})/g,
  /(\b(?:key|token|secret)["'`*]*\s+(?:is\s+)?["'`*]*)((?=[\w-]*\d)[\w-]{40,})/gi,
  // The name of a variable says that this is a key, so its value needs no number.
  /(\b(?:[A-Z0-9]+_)*(?:KEY|TOKEN|SECRET|PASSWORD|PASS)["'`]?\s*[:=]\s*["'`]?)((?=[^\s"'`]*[a-z])(?=[^\s"'`]*[A-Z0-9])[\w.~+/=-]{12,})/g,
  // The code in the address of a sign-in.
  /([?&#](?:code|state|access_token|refresh_token|id_token|token|key|api_key|signature|sig|client_secret)=)([\w.~%+/-]{12,})/gi,
  /((?:password|passwd|passphrase|secret|token|api[ _-]?key|auth[ _-]?key|access[ _-]?key)["'`]?\s*(?:is\s*:?|[:=])\s*["'`]?)((?=[^\s"'`]*\d)[^\s"'`,;)<>]{8,})/gi,
];
/** A picture or a packed page also looks random, but no key is so long. */
const PACKED = /(base64,[A-Za-z0-9+/=]+|[A-Za-z0-9+/=]{400,})/;
const LONG_WORD = /(?<![\w/.%=&?#@:-])(?!(?:toolu|call|msg|req)_)[\w!@#$%^&*+=~-]{14,}(?![\w(])/g;
/** Letters of both sizes and numbers that change all the time. No name or commit looks so. */
function is_random(word: string): boolean {
  if (!/\d.*\d/.test(word) || !/[a-z]/.test(word) || !/[A-Z]/.test(word)) return false;
  if (/^[\dTZ:.-]+$/.test(word)) return false;
  const kinds = [...word].map((one) =>
    /\d/.test(one) ? 0 : /[a-z]/.test(one) ? 1 : /[A-Z]/.test(one) ? 2 : 3,
  );
  return kinds.filter((kind, at) => at > 0 && kind !== kinds[at - 1]).length / word.length >= 0.35;
}
export function without_secrets(text: string): { readonly text: string; readonly found: number } {
  let found = 0;
  const hide = () => {
    found++;
    return MARK;
  };
  let clean = text;
  for (const shape of SHAPES) clean = clean.replace(shape, hide);
  for (const shape of NAMED)
    clean = clean.replace(shape, (whole: string, before: string, value: string) =>
      value.startsWith('[a') ? whole : before + hide(),
    );
  clean = clean
    .split(PACKED)
    .map((part, at) =>
      at % 2 === 1 ? part : part.replace(LONG_WORD, (word) => (is_random(word) ? hide() : word)),
    )
    .join('');
  return { text: clean, found };
}
