/** Keys that an agent can print. Each form needs its prefix and enough of the key to tell it from text. */
const REDACTED = '[redacted]';
// Tool details can hold JSON text or terminal colors, so a key can follow the letter that ends an
// escape, such as \n or [32m.
const KEY_FORMS = [
  /gh[oprsu]_[A-Za-z0-9]{36,}/g,
  // The longer GitHub App token: the app number and a signed token.
  /ghs_\d+_eyJ[\w.-]{36,}/g,
  // A signed token, such as the sign-in of an agent. The length of its signature leaves out examples.
  /eyJ[\w-]{16,}\.eyJ[\w-]{16,}\.[\w-]{80,}/g,
  /github_pat_\w{50,}/g,
  /sk-ant-[a-z]+\d{2}-[\w-]{40,}/g,
  /sk-(?<=(?:^|[^\w-]|\\[nrt]|\[[\d;]*[mK])sk-)(?:(?:proj|svcacct|admin)-[\w-]{40,}|[A-Za-z0-9]{32,})/g,
  /xox[a-z]-\d[A-Za-z0-9-]{20,}/g,
  /AKIA(?<=(?:^|[^A-Za-z0-9]|\\[nrt]|\[[\d;]*[mK])AKIA)[A-Z2-7]{16}(?![A-Za-z0-9])/g,
  // Google's API key, access token, refresh token and Gemini authorization key.
  /AIza(?<=(?:^|[^A-Za-z0-9]|\\[nrt]|\[[\d;]*[mK])AIza)[\w-]{35}(?![\w-])/g,
  /ya29\.(?<=(?:^|[^\w-]|\\[nrt]|\[[\d;]*[mK])ya29\.)[\w-][\w.-]{28,}[\w-]/g,
  // A URL path can hold `v1//0`, so no path character comes before it.
  /1\/\/0(?<=(?:^|[^\w/.+-]|\\[nrt]|\[[\d;]*[mK])1\/\/0)[\w-]{40,}/g,
  /AQ\.Ab(?<=(?:^|[^\w.-]|\\[nrt]|\[[\d;]*[mK])AQ\.Ab)[\w-]{40,}/g,
  // The body starts with one of these in RSA, EC, Ed25519 and OpenSSH keys, so a path or a hash
  // after a header stays. Lines can carry numbers or diff signs. A shortened output can lack the
  // end line, which counts only when near.
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----(?:\\[nrt]|[\s\d|:→+-]){1,24}(?:M[CHI]|b3Blb)[A-Za-z0-9+/=]{55,}(?:(?:\\[nrt]|[\s\d|:→+-]){1,24}[A-Za-z0-9+/=]{60,})*(?:[\s\S]{0,100}?-----END (?:[A-Z]+ )*PRIVATE KEY-----)?/g,
];

/** `text` without keys of a known form. */
export function without_known_keys(text: string): string {
  return KEY_FORMS.reduce((result, form) => result.replace(form, REDACTED), text);
}
