// Keys, passwords and sign-in codes. People paste them into chats. A message that holds something like one goes out as a whole,
// before anything is counted, saved or shown, so the agent never sees it. If it is not sure, the message goes out too.

/** Keys that say what they are. */
const KNOWN_KEYS = [
  /-----BEGIN|PuTTY-User-Key|\bssh-(?:rsa|ed25519|dss)\s+AAAA|\becdsa-sha2-|AGE-SECRET-KEY|\bnsec1|otpauth:\/\//i,
  /(?:^|[^A-Za-z0-9])(?:sk|pk|rk|whsec|ak|sbp|sb_secret|sb_publishable|ghp|gho|ghu|ghs|ghr|github_pat|glpat|gldt|xox[a-z]|xapp|npm|pypi|hf|r8|gsk|xai|pplx|dop_v1|doo_v1|shp(?:at|ss|ca|pa)|sq0[a-z]{3}|lin_api|ntn|figd|figu|rnd|nvapi|tskey|vercel|dapi|glsa|phc|phx|sntrys|sntryu|pat|key|secret|token|tok|SG|EAA[A-Z])[-_.](?=[\w.-]*\d|[\w.-]*[a-z][A-Z])[\w.+/=-]{8,}/,
  /\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[A-Z0-9]{12,}|\bAIza[\w-]{20,}|\bya29\.|\b1\/\/0[\w-]{10,}|\bGOCSPX-|\beyJ[\w-]{8,}|\bEAA[A-Za-z0-9]{20,}/,
  /\b(?:bearer|basic)\s+[\w.+/=-]{12,}/i,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s@]+@/i, // A name and a password in an address.
  /[?&#;](?:[\w-]*(?:token|key|secret|sig|signature|code|password|pwd|auth|session|sid|otp|magic|invite))=[^\s&]{4,}/i,
  /(?:AccountKey|SharedAccessKey|SharedAccessSignature|Password|Pwd)\s*=\s*[^\s;]{3,}/i,
  /\b[A-Za-z][A-Za-z0-9_]*_?(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|DSN|CREDENTIALS?|AUTH)["']?\s*[=:]\s*["']?[^\s"']{3,}/,
  /["'](?:[\w-]*(?:token|key|secret|password|passwd|pwd|credential|cookie|authorization)[\w-]*)["']\s*:\s*["'][^"']{3,}/i,
  /\b(?:cookie|set-cookie|authorization|x-api-key)\s*:\s*\S/i,
  /(?:^|\s)--?(?:[\w-]*(?:token|password|passwd|pass|pwd|secret|key|credentials?|auth))[ =]+[^\s-]\S*|\bsshpass\b|\bsudo -S\b|\bmysql\b.*\s-p\S|\bcurl\b.*\s-u\s*\S+:\S/i, // In a command.
  /hooks\.slack\.com|discord(?:app)?\.com\/api\/webhooks|webhook\.office|\/webhooks?\/\S{12,}/i,
];
/** These words alone are enough: the secret can stand in the next line, or be a plain word. */
const SPEAKS_OF_IT = /pass(?:word|wort|code|phrase|key)|passwd|\bpwd\b|\bpw\b|\bpass\s*(?:is|:|=)|\bcontrase(?:ñ|n)a|\blosung|parola d['’]ordine|maiden name|m[äa]dchenname|\bpsw\b|\bpuk\b|\bm?tan\b|steam guard|\bnet user \w|\bsafe (?:opens?|is|code)\b|(?:[2-5]x?|twice|times) (?:left|right) to|the usual (?:one|pass|with)|its the usual|all one word|\bone word\b|with (?:the |a )?spaces?\b|when it asks|(?:to|please) unlock\b|people type|all (?:lower ?case|caps|small)\b|with a capital|sticky note|\bpass?w[oa]?r?d\w*|palavra[- ]?passe|wi-?fi\b[^.?!\n]{0,40}\b(?:is|=)\s|unlock(?:s|ed)? (?:it |this |that )?with|opens? with|geht (?:auf )?mit|schl(?:ü|ue)ssel (?:ist|vom|für)|haslo|segredo|\bsenha|\bclave\b|mots? de passe|\bmdp\b|wachtwoord|\bsenha\b|has[łl]o\b|пароль|密码|パスワード|kennwort|zugangsdaten|zugangscode|\bgeheim|c[óo]digo que|code (?:que|re[çc]u|par sms)|mnemonic|metamask|\bledger (?:words|phrase)|authenticator|\bauthy\b|\b(?:otp|totp|2fa|mfa)\b|one[- ]time (?:code|pass)|(?:verification|sign-?in|log-?in|auth\w*|security|recovery|back-?up|access|activation|confirmation|invite|door|gate|alarm|entry|six[- ]digit|6[- ]digit) codes?\b|private key|secret key|client secret|seed (?:phrase|words)|recovery (?:phrase|words|key)|\bcvv\b|\bcvc\b|sort code|\bpin (?:is|code|number)\b/i;
/** These words need something beside them that can be the secret. */
const CAN_SPEAK_OF_IT = /\b(?:keys?|tokens?|secrets?|credentials?|creds|log-?ins?|sign-?ins?|user-?names?|api|pin|codes?|wi-?fi|ssid|licen[cs]e|serial|vpn|ssh|card|karte|tarjeta|carte|iban|konto|account|exp(?:ires?|iry)?|sms|text(?:ed)? me|call me|phone|telefon|tel|whatsapp|c[óo]digo|benutzer|usuario|vault|router|admin|root)\b/i;
/** A question of an agent for one of these. The next words of the person can then be the secret itself. */
export const asks_for_a_secret = (text) => SPEAKS_OF_IT.test(text) || /\b(?:enter|paste|send|give|tell|provide|share|type|need|what(?:'s| is)|set)\b[^.?!\n]{0,80}\b(?:keys?|tokens?|codes?|secrets?|credentials?|pin|log-?in|digits?|numbers?)\b/i.test(text) || /\bdigits\b|on the back/i.test(text);

const COMMON = /^(?:a|an|the|i|you|it|is|are|was|to|of|in|on|and|or|but|not|no|so|my|your|we|this|that|for|with|be|do|can|have|at|as|if|me|he|she|they|then|just|all|from|by|what|how|its|there|will|get)$/;
const switches = (text, rule) => { let n = 0; for (let i = 1; i < text.length; i++) if (rule.test(text[i]) !== rule.test(text[i - 1])) n++; return n; };
/** A long string that nobody would type as a word. */
function is_random(typed) {
  const word = typed.replace(/^["'“”‘’`([{<]+|["'“”‘’`)\]}>.,;:]+$/g, '');
  if (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i.test(word)) return true;
  const digit = /\d/.test(word), letter = /[a-z]/i.test(word), mixed = digit && letter;
  if (/^[A-Za-z]{4,}[-_.]?\d{1,4}[!@#$%&*?]+$/.test(typed.replace(/^["'“‘`(]+|["'”’`),.;:]+$/g, ''))) return true; // Such as a word, a number and a sign.
  if (/^[a-z]{4}(?:-[a-z]{4}){3}$/i.test(word) || (word.length >= 8 && /^[A-Za-z-]+$/.test(word) && word.split('-').some((part) => switches(part, /[A-Z]/) >= 3 && !/^(?:(?:By|Id|Is|On|To|In|Of|Up|At|As|Or|My|No|Do|Ui|Db|Js|Ts)(?![a-z])|[A-Z]{0,4}[a-z]{2,})+[A-Z]{0,4}$/.test(part)))) return true;
  if (word.length >= 24 && /^[\w+/=-]+$/.test(word) && switches(word, /[A-Z]/) > word.length * .3) return true;
  if (word.length >= 8 && mixed && /[^\s][!@#$%^&*~?+=][^\s]/.test(word) && !/^[\w./-]+[?#=][\w=&-]*$/.test(word)) return true; // Such as a password with a sign in it.
  if (/^(?:[A-Z0-9]{3,8}-){2,}[A-Z0-9]{3,8}$/i.test(word) && mixed && word.split('-').filter((part) => /\d/.test(part) && (/[a-z]/i.test(part) || part.length > 4)).length) return true; // Such as a license.
  for (const part of word.split(/[-_./\\:,;|()[\]{}<>"'`@#?&=]+/)) {
    if (part.length < 10) continue; const both = /\d/.test(part) && /[a-z]/i.test(part);
    if (/^\d{9,}$/.test(part) || (/^[0-9a-f]{12,}$/i.test(part) && both) || (both && switches(part, /\d/) >= 2) || (both && part.length >= 16)) return true;
    if (part.length >= 14 && switches(part, /[A-Z]/) >= 5 && !/^(?:[A-Z]?[a-z]{2,}|[A-Z]{2,4}(?=[A-Z]|$))+$/.test(part)) return true; // Upper and lower case with no words in it.
    if (part.length >= 20 && !/[aeiouy]/i.test(part.slice(0, 12))) return true;
  }
  return /[A-Za-z0-9+/]{30,}={0,2}$/.test(word) && /[A-Z]/.test(word) && /[a-z]/.test(word) && digit;
}

/** Says if a text can hold a key, a password, a code or a long random string. A key can also be cut in two by the end of a line. */
/** A text that is longer was pasted. It goes out as a whole. */
const LONGEST = 8000;
export function has_secret(text) {
  if (typeof text !== 'string' || !text) return false; if (text.length > LONGEST) return true;
  return holds_one(text) || (/\n/.test(text) && [/[ \t]*\\?\r?\n[ \t]*/g, /[ \t]*\\?\r?\n[ \t>|]*(?=\S)/g].some((cut) => { const whole = text.replace(cut, ''); return KNOWN_KEYS.some((rule) => rule.test(whole)); }) ) || [...text.matchAll(/(\S+)[ \t]*\\?\r?\n[ \t>|]*(?=(\S+))/g)].some(([, first, b]) => { const a = first.replace(/\\+$/, ''); return /[\w+/=-]$/.test(a) && /^[\w+/=-]/.test(b) && !is_word(a) && !is_word(b) && is_random(a + b); });
}
const is_word = (part) => /^[\p{L}'’]+$/u.test(part) || /^\d{1,3}$/.test(part) || /^v?\d+(?:\.\d+)+$/.test(part);
function holds_one(text) {
  if (KNOWN_KEYS.some((rule) => rule.test(text)) || SPEAKS_OF_IT.test(text)) return true;
  const plain = text.replace(/\b20\d\d-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z?)?\b/g, ' '), all = plain.split(/\s+/).filter(Boolean);
  if (all.some(is_random)) return true;
  for (const [row] of plain.matchAll(/(?:\d[\s().-]{0,3}){10,}/g)) { const parts = row.trim().split(/\D+/).filter(Boolean).map(Number); if (parts.some((one, i) => i && one <= parts[i - 1]) || Math.max(...parts) > 999) return true; } // A card, an account or a phone. A list of small numbers that grows is none.
  // A code or a password that stands alone is the whole message.
  if (all.length === 1 && (/^\W*\d{4,}\W*$/.test(all[0]) || (all[0].length >= 6 && /\d/.test(all[0]) && /[a-z]/i.test(all[0]) && !/^v?\d+(?:\.\d+)+$|^\w+\.\w{1,5}$|^\d+(?:st|nd|rd|th|ish|px|ms|kb|mb|gb|am|pm|days?|hours?)$/i.test(all[0])))) return true;
  for (const [, a, b] of plain.matchAll(/(?<![\d.,-])(\d{3}|\d{4})[ -](\d{3,4})(?![\d,-]|\.\d)/g)) if (a.length === b.length && !(+a < +b && +a % 10 === 0 && +b % 10 === 0) && !(/^(?:19|20)\d\d$/.test(a) && /^(?:19|20)\d\d$/.test(b))) return true; // Two halves of a code.
  if (/(?:\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|null|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun)\b[\s,-]*){4,}/i.test(plain)) return true; // A code that somebody spoke.
  if (all.length <= 4 && all.some((word) => /^\W*(?=\w*\d)(?=\w*[a-z])(?=\w*[A-Z])\w{5,}\W*$/.test(word))) return true;
  if ((plain.match(/(?:^|\n)\s*\d+[.):]?\s+[a-z]{3,8}\s*(?=\n|$)/g) ?? []).length >= 6) return true; // A list with one word in each line.
  const near = CAN_SPEAK_OF_IT.test(plain) ? [...plain.matchAll(new RegExp(CAN_SPEAK_OF_IT, 'gi'))].map((found) => plain.slice(Math.max(0, found.index - 120), found.index + 160)) : [];
  if (near.some((plain) => /\b\d{4,8}\b/.test(plain.replace(/\b20[12]\d\b|\b\d+ (?!(?:is|was|works|expires|has|this|as|pls|thx|thanks)\b)[a-z]{3,}s\b/g, ' ')) || /\b\d{3}[ -]\d{3}\b/.test(plain) || plain.split(/\s+/).some((word) => word.length >= 6 && /\d/.test(word) && /[a-z]/i.test(word) && !/^\W*v?\d+(?:\.\d+)+\W*$/.test(word)) || /\b(?:keys?|tokens?|secrets?|creds|credentials?|pin|wi-?fi|log-?in|user-?name)\s*(?:is|are|:|=|->)\s*\S|\bcodes?\s*(?::|=|->)\s*\S/i.test(plain))) return true;
  // Four groups of four letters, as Google writes the ones for an app. And twelve words in a row that make no sentence, as a wallet has them.
  for (const [group] of plain.matchAll(/(?<![\p{L}])(?:[a-z]{4} ){3}[a-z]{4}(?![\p{L}])/gu)) if (group.split(' ').filter((word) => !/[aeiouy]/.test(word) || /[^aeiouy]{4}|[jqxz]|^[^aeiouy]{3}/.test(word)).length >= 2) return true;
  let row = 0; for (const word of plain.split(/[\s,'"“”]+/).filter(Boolean)) { row = /^[a-z]{3,8}$/.test(word) && !COMMON.test(word) ? row + 1 : 0; if (row >= 12) return true; }
  return false;
}

// ---------- What has no label ----------
// Most passwords and codes stand in a chat without a word that names them. So this part asks the other question: is each piece of the text
// of a kind that people type in a sentence? One piece that is not takes the message out.

const HIDDEN = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFFA0\u{E0000}-\u{E007F}]|\uFEFF(?=.)/u;
const WITH_DIGITS = /^(?:v?\d{1,3}(?:\.\d{1,3}){0,3}[a-z]{0,2}|\d{1,3}(?:[.,]\d{1,3})?(?:st|nd|rd|th|px|ms|kb|mb|gb|tb|am|pm|min|mins|sec|secs|hrs?|days?|weeks?|months?|years?|fps|cm|mm|km|kg|ml|rem|em|vh|vw|pt|deg|eur|usd|gbp|uhr|times)|[a-z]{1,3}\d{1,2}|\d{1,3}[a-z]{1,2}\d?|(?:19|20)\d\ds?|\d{1,2}[:.h]\d\d(?:am|pm)?|\d{3,4}p|python3?|html5|css3|mp[34]|h26[45]|utf-?8|utf-?16|sha-?(?:1|256|512)|md5|base64|sqlite3|es20\d\d|es[56]|node\d\d|vue[23]|react1\d|iphone\d{1,2}|ipad\d|windows1[01]|win1[01]|web3|x64|x86|arm64|i18n|a11y|l10n|k8s|log4j|gpt-?\d(?:\.\d)?o?|claude-?\d|opus-?\d|sonnet-?\d|haiku-?\d|o[134]|b2b|b2c|y2k|24\/7|covid-?19|a4|a5|a3)$/i;
const FEW_VOWELS = /^(?:https?|x?html|xml|css|ctrl|mysql|grpc|pdfs?|pngs?|svgs?|jpgs?|mdx?|tsx?|jsx?|npm|pnpm|cmd|src|btns?|msgs?|pls|plz|thx|thnx|hmm+|mmm+|brr+|grr+|pfft?|psst|shh+|tbh|btw|nvm|wtf|omg|rn|lgtm|ngl|imho|fml|fwiw|ty|prs?|dbs?|tmp|pkg|cfg|ngrok|nginx|tcp|udp|dns|ssl|tls|vps|vpn|lmdb|xxx+|zzz+|str|std|ptr|mtls|vms?|cdn|gdpr|dhcp|smtps?|sftp|rtf|xls|xlsx|ppt|pptx|docx?|crwth|cwm|nth|rhythms?|vscode|kbd|mgmt|mngr|cmdk|dmgs?|wdym|tldr|rtl|mvp|crm|cms|bpm|rpm|fps|kph|mph|www|bbq|dvds?|cds?|tvs?|hdr|gmt|nbd|jk|fr|kk+|zsh|bsd|ffs|smh)$/i;
const UNIT_AFTER = /^(?:[a-z]{3,}s|people|px|ms|kb|mb|gb|words?|women|men|children|sheep|fish|eur|euros?|usd|dollars?|gbp|quid|kr|km|miles?|feet|ft|steps?|calories|kcal|times|points?|lines?|rows?|users?)$/i;
const SMALL = new Set(`a an and any are as at be been but by can did do does don't dont for from get got had has have he her here him his how i i'm im if in into is isnt isn't it it's its just
  let lets let's like me my no not now of off ok on one only or our out over please pls she should so some than that that's thats the their them then there these they this those to too up us
  was we were what what's when where which who why will with without would yes you your you're really very still again also because about after before all both each more most less never ever
  ich du er sie es wir ihr der die das ein eine und oder nicht ist sind war mit für von zu den dem im am auf bitte mal noch auch wie was le la les un une des et ou est pas pour dans que qui je tu il elle nous vous sur avec
  el los las una y o es no por para con en de del al se si mi tu lo como più non che di da per il gli ho ha è sono het een van en niet dat op te met voor ik je w z na nie jest się do to`.split(/\s+/));
const ROW = 4; // So many words in a row, with no small word between them, are a wallet or a password sooner than a sentence.
const STARTS = /^(?:make|move|fix|add|remove|delete|change|use|show|open|close|run|write|build|try|keep|put|take|check|rename|update|create|find|look|read|send|set|give|tell|turn|start|stop|merge|push|pull|commit|deploy|revert|undo|redo|replace|test|draft|rewrite|shorten|cut|copy|sort|list|explain|compare|call|ask|leave|wait|continue|finish|drop|clean|split|import|export|install|restart|same|next|new|more|less|too|wrong|good|great|nice|better|looks|sounds|works|thanks|cool|perfect|sorry|maybe|wow|haha|lol|oh|hey|hi|hello|morning|yes|yeah|ok|okay|no|nope|great|love|hate|every|two|three)$/;
const NUMBER_WORD = /\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|null|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|deux|trois|quatre|cinq|sept|huit|neuf)(?:[\s,-]+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|null|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|deux|trois|quatre|cinq|sept|huit|neuf))+\b/i;

/** Letters that make no word: many consonants in a row, or none of the vowels. */
function no_word(part) {
  if (FEW_VOWELS.test(part) || /[^\x00-\x7F]/.test(part)) return false;
  const low = part.toLowerCase(), short = low.replace(/tsch|sch|tch|ch|sh|th|ph|gh|ck|ng|qu/g, 'n');
  return /^[a-f]{8,}$/.test(low) || /[b-df-hj-np-tv-xz]{5}/.test(short) || (part.length >= 4 && !/[aeiouy]/.test(low) && !/(.)\1\1/.test(low))
    || (part.length >= 15 && !/(?:tions?|ments?|ness|ings?|ly|able|ible|ities|ity|ed|isms?|ists?|ical|ious|ous|ive|less|ful|ship|ung|ungen|keit|heit|schaft|lich|isch)$/.test(low))
    || (/[a-z]/.test(part) && /[A-Z]/.test(part) && switches(part, /[A-Z]/) >= 4 && !/^(?:[A-Z]?[a-z]{2,}|[A-Z]{1,4}(?=[A-Z][a-z]|$))+$/.test(part));
}
/** A word, a sign and a number, such as Kettle#8 or lamp-room-65. Versions, parts and tickets are none. */
const WORD_SIGN_NUMBER = /^(?=.*\p{L}{3})(?=.*\d)[\p{L}\d]+(?:[-_.#+~]+[\p{L}\d]+)+$/u, COUNTED = /(?:^|[-_.])(?:v|ver|version|part|phase|step|stage|chapter|draft|day|week|month|year|page|figure|fig|table|level|round|sprint|episode|ep|top|q|h|section|item|issue|pr|no|nr|kiln|room|unit|test|plan|option|opt|line|lines|slot|zone|gen|covid|iso|utf|rfc|sha|es|gpt|claude|opus|sonnet|haiku|node|python|under|over|age|pre|post|mid|non|co|cone|post)[-_.]?\d{1,4}(?:[-_.]|$)|^[A-Z]{2,6}-\d{1,6}$|^\d{1,4}-(?:\p{L}+)(?:-\p{L}+)*$|\.(?:js|ts|mjs|py|md|css|html|json|csv|xlsx?|docx?|pdf|png|jpe?g|svg|txt|yml|yaml|sh|rs|go|sql|c|h|cpp|swift|kt|mp[34]|wav|zip)$|(?:19|20)\d\d(?!\d)/iu;
/** Four digits after such a word are a size: “the kiln went to 1291”. But not if a door, a lock or a device stands near it. */
const SIZE = /(?:\b(?:went|goes|go|up|down|set|got|get|jumped|climbed|rose|fell|dropped) to|\b(?:at|about|around|over|under|below|above|nearly|almost|reached|hit|sold|counted|printed|asked for|took|made|only|another|of the|the first|says|total|is that)) \d{4}$/i, OPENS = /\b(?:door|gate|lock\w*|unlock\w*|open\w*|safe|garage|codes?|pins?|enter\w*|typ(?:e|es|ing)|dial|press|punch|keypad|sim|puk|phone|mobile|ipad|iphone|laptop|tablet|screen|box|keys?|cards?|bank|account|combination|building|lift|elevator|bike|suitcase|disarm|alarm (?:is|with|off)|log|sign|sent|text(?:ed)?|sms|call|use|try|digits?|number|passwo\w*|voicemail|locker|t[üu]r|haus\w*|schloss|puerta|porte|porta|deur|drzwi)\b/i;
const is_size = (text, typed) => { const at = text.search(new RegExp(`(?<![\\d.,])${typed}(?![\\d.,]\\d|\\d|[*#])`)); return at > 0 && SIZE.test(text.slice(0, at + 4)) && !OPENS.test(text.slice(Math.max(0, at - 90), at + 40)); };
const PLAIN_SHAPE = /^(?:[b-df-hj-np-tv-z]{0,3}[aeiouy]{1,3}){1,4}[b-df-hj-np-tv-z]{0,3}[.,:;!?]?$/;
/** One piece between two spaces. */
function is_strange(typed, next, before, port = false, whole = '') {
  if (/^[a-z]{1,14}[.,:;!?]?$/.test(typed)) return !PLAIN_SHAPE.test(typed) && no_word(typed.replace(/\W$/, '')); // Most words end here.
  const word = typed.replace(/^[^\p{L}\p{N}$€£#@~/.\\]+|[^\p{L}\p{N}]+$/gu, '');
  if (/[\w.+-]+@[\w-]+\.\w/.test(typed)) return true; // An address of a person stands beside a password too often.
  if (new Set(typed.replace(/[\p{L}\p{N}\s?!.,…'"“”‘’`()<>/=:;{}[\]|&+*_-]/gu, '')).size >= 2 && typed.length >= 6 && !/^[$€£]/.test(typed)) return true;
  if (/[\p{L}\p{N}][!$%^&*§][\p{L}\p{N}]/u.test(typed) && !/&&|\p{L}\*\p{L}|\?.*=/u.test(typed)) return true;
  if (/^[^\p{L}\p{N}]*\d{3,}[*#]/u.test(typed)) return true;
  if (/^[$€£]?\d{1,3}(?:[.,']\d{3})+(?:[.,]\d\d?)?[%€$£k]?$/.test(word) || /^[$€£]\d+(?:[.,]\d+)?[km]?$/i.test(word) || /^#\d{1,6}$/.test(word) || /^\d+(?:[.,]\d+)?[%€$£]$/.test(typed.replace(/[^\w%€$£]+$/, ''))) return false;
  if (/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(word)) { const parts = word.split(/\D/).map(Number), year = Math.max(...parts); return !((year >= 1900 && year < 2100 && parts.filter((one) => one <= 31).length === 2) || (parts[0] <= 31 && parts[1] <= 12 && parts[2] >= 20 && parts[2] <= 30) || /\.\d+\./.test(word)); }
  if (/^\d{4}-\d\d-\d\dT/.test(word)) return false; if (WORD_SIGN_NUMBER.test(word) && !COUNTED.test(word) && !WITH_DIGITS.test(word)) return true;
  const parts = word.split(/[^\p{L}\p{N}]+/u).filter(Boolean); if (parts.filter((part) => /^\d+$/.test(part)).length >= 4) return true;
  for (const part of parts) {
    if (/^\d+$/.test(part)) { if (part.length < 4 || /^(?:19|20)\d\d$/.test(part)) continue; if (part.length <= 6 && parts.length === 1 && UNIT_AFTER.test(next)) continue; if (/^(?:3000|3001|5000|5173|8000|8080|8443|5432|6379|4000|9000)$/.test(part) && (port || /localhost|127|^:/i.test(before + typed))) continue; if (part.length === 4 && parts.length === 1 && is_size(whole, part)) continue; return true; }
    if (/\p{N}/u.test(part)) { if (!WITH_DIGITS.test(part) && !WITH_DIGITS.test(word)) return true; continue; }
    if (no_word(part)) return true;
  }
  return false;
}
/** A row of words that makes no sentence, as a wallet or a password of plain words has it. */
function odd_row(text) {
  const word_of = /^[a-z]{3,10}$/, bare = (word) => word_of.test(word) && !SMALL.has(word) && !COMMON.test(word);
  for (const line of [text, ...text.split('\n')]) {
    const words = (/\d/.test(line) ? line.toLowerCase().replace(/\d+\s*[.):]?/g, ' ') : line.toLowerCase()).split(/[\s,;|"“”()]+/).filter(Boolean); let row = 0;
    for (const word of words) { row = bare(word) ? row + 1 : 0; if (row >= (/[.!?]/.test(line.replace(/\d+\./g, '')) ? 8 : 6)) return true; }
    // A few words with no small word between them, that also do not start with a thing to do.
    for (const [part, least] of [[line, 3], ...line.split(/[,.!?;:()\n]+/).map((one) => [one, 4])]) {
      const all = part.toLowerCase().replace(/\d+/g, ' ').split(/[\s"“”]+/).filter(Boolean);
      if (all.length >= least && all.length <= 8 && all.every(bare) && !STARTS.test(all[0]) && !all.some((word) => /(?:ing|ed)$/.test(word))) return true;
    }
    row = 0; for (const word of line.toLowerCase().split(/[\s"“”()]+/)) { row = bare(word) && !STARTS.test(word) && !/(?:ing|ed|ly)$/.test(word) ? row + 1 : 0; if (row >= ROW) return true; }
  }
  return false;
}
/** Three or more words with hyphens, such as a password of plain words. A few of them are normal English. */
const JOINED = /(?<![\p{L}\p{N}/._-])\p{L}{3,}(?:-\p{L}{3,}){2,}(?![\p{L}\p{N}/_-]|\.\p{L})/gu;
export function is_unsure(text) {
  if (typeof text !== 'string' || !text) return false; if (text.length > LONGEST) return true;
  const line = text.normalize('NFKC'); if (HIDDEN.test(text) || NUMBER_WORD.test(line)) return true;
  if (/(?:^|[\s"'(])(?:[A-Za-z0-9][\s,.-]+){5,}[A-Za-z0-9](?![\p{L}\p{N}])/u.test(line.replace(/\b[aAI]\b/g, 'the'))) return true; // Letters and numbers that somebody spelled.
  if (/\d/.test(line)) for (const [row] of line.matchAll(/(?<![\p{L}\p{N}.:])\d{1,4}(?:\s*[-/,]\s*|\s+)\d{1,4}(?:(?:\s*[-/,]\s*|\s+)\d{1,4})+(?![\p{L}\p{N}])/gu)) { const all = row.split(/\D+/).map(Number); if (all.some((one, i) => i && one !== all[i - 1] + 1) && is_strange(row.replace(/\s+/g, ''), '', '')) return true; }
  if ([...line.matchAll(JOINED)].some(([one]) => !one.split('-').some((word) => SMALL.has(word.toLowerCase())))) return true;
  const port = /\b(?:port|localhost)\b/i.test(line), all = line.split(/\s+/).filter(Boolean); if (all.some((one, i) => is_strange(one, (all[i + 1] ?? '').replace(/[^\p{L}]+$/u, ''), all[i - 1] ?? '', port, line))) return true;
  return odd_row(line);
}

const YES = /^\W*(?:yes|yep|yeah|ok(?:ay)?|no|nope|done|continue|go on|go ahead|stop|thanks|thank you|perfect|great)\W*$/i;
/** Takes out each message and each answer that can hold one. Goes through a chat in order: after a word such as “password”, or a
 *  question of an agent for a code, the next short message can be the secret itself, so it goes out too. */
export function without_secrets(said, answered) {
  const chats = new Map(), out = new Set(), typed = new Set(said.map((one) => one.chat)); answered = answered.filter((one) => typed.has(one.chat)); // An answer in a chat in which the person never typed is of no use.
  for (const one of [...said, ...answered]) (chats.get(one.chat) ?? chats.set(one.chat, []).get(one.chat)).push(one);
  for (const all of chats.values()) {
    all.sort((a, b) => a.t - b.t); let asked = false, warned = -Infinity, dropped = -Infinity;
    for (const one of all) {
      const short = one.text.trim().split(/\s+/).length <= (asked ? 25 : 12), told = one.by === 'person' && short && one.t - warned < 30 * 60_000 && !YES.test(one.text);
      const after = one.by === 'person' && one.t - dropped < 30 * 60_000 && one.text.trim().split(/\s+/).length <= 6 && (/\d/.test(one.text) || !/[\s?]/.test(one.text.trim())) && !YES.test(one.text); // The rest of what the message before it began.
      if (told || after || has_secret(one.text) || is_unsure(one.text)) out.add(one); if (one.by === 'person') dropped = has_secret(one.text) || after ? one.t : -Infinity;
      if (one.by === 'person' ? SPEAKS_OF_IT.test(one.text) || /\b(?:key|token|secret|pin|code|log-?in|user-?name|creds|credentials)\W*(?:is|:|=)?\W*$/i.test(one.text) : asks_for_a_secret(one.text.slice(-1200))) { warned = one.t; asked = one.by !== 'person' && SPEAKS_OF_IT.test(one.text.slice(-300)); } else if (one.by === 'person' && !short) warned = -Infinity;
    }
  }
  return { said: said.filter((one) => !out.has(one)), answered: answered.filter((one) => !out.has(one)), out: out.size };
}

/** The name of a file, a folder or a version says little, so it goes out sooner: only plain words and short numbers stay. */
export const strange_name = (name) => has_secret(name) || HIDDEN.test(name) || (/^[\p{L}-]+$/u.test(name) && name.split('-').length > 3) || name.split(/[^\p{L}\p{N}]+/u).some((part) => /^\p{L}+$/u.test(part) && no_word(part)) || /[\p{L}\p{N}][!$%^&*#][\p{L}\p{N}]/u.test(name) || /[A-Z][a-z]+[-_. ][A-Z][a-z]+[-_. ]?\d/.test(name) || name.split(/[-_./\\ ]+/).some((part) => /\d/.test(part) && /[a-z]/i.test(part) && !/^(?:v\d+|\d+(?:px|x|k|st|nd|rd|th|d|mb|am|pm)|[a-z]{1,4}\d{1,2}|[a-z]+\d{1,2})$/.test(part)) || (/ /.test(name) && (odd_row(name.replace(/\.\w{1,5}$/, '').split(/[\\/]/).pop()) || /@/.test(name))) || /(?:^|[^a-z])pas+w/i.test(name);
