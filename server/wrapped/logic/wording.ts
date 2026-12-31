export const count = (n: number) => Math.round(n).toLocaleString('en-GB');
export const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${count(n)} times`);
/** A value carries its unit, so no writer can give it another one. */
export const unit = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
/** One decimal for a small number. */
export const short = (n: number) => (n < 10 ? String(Math.round(n * 10) / 10) : count(n));
export const percent = (part: number, whole: number) => `${Math.round((100 * part) / whole)}%`;

export function length_of(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return unit(Math.round(hours / 24), 'day');
  const parts = [hours && unit(hours, 'hour'), minutes % 60 && unit(minutes % 60, 'minute')];
  return parts.filter(Boolean).join(' ');
}

/** The words of a text without its marks, so that “Ok!” and “ok” are the same message. */
export const bare = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}' /]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
export const one_line = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The words of any work, and of the app itself. They name no subject. */
const USUAL = new Set(
  `
    able about above across added adds after again agent agents allow allows almost along
    already also although always another answer answers anyone anything approval approved aren't
    around away back because been before behind being below best better between boss both brief
    bring brings build builds built call calls can't cannot change changed changes chat check
    checked checks chief clean cleanup clear close closed closes code come comes
    complete completed confirm conversation conversations could create created creates current
    data days decide delete deploy design designs didn't different does doesn't doing don't done
    down during each early else enough even ever every everyone everything explain explore extra
    feel feeling feels file files final find finds fine finish finished first fixed fixes from
    full general gets getting give given gives giving goes going good great half have having
    help helps hence here high hold holds hour hours however implement improve improvement
    inside instead into investigate isn't it's item items jobs just keep keeps kept kind know
    known land large last late later leave left less like line lines list lists live long look
    looking looks lots made main make makes making manager managers many merge message messages
    might mode model models modes month months more most move moves much must name names near
    need needed needs never next nice nobody normal nothing number numbers okay once only onto
    open opened opens option options ordinary other outside over page pages panels part parts
    people person place places plan plans prepare previous project projects proposal proposals
    puts question questions rather read reading reads ready real really regular release releases
    remove removed removes rename replace research rest review reviews right running runs said
    same says second seem seems send sends sent separate several shall short should show shows
    since single small some someone something soon sort staff stage stages start started starts
    state states still stop stopped stops sure system systems take taken takes taking talk task
    tasks tell tells test tested testing tests text than that that's their them then there
    therefore these they thing things think third this those though three through thus ticket
    tickets time times today told tomorrow turn turns twice type types under understand until
    update updated updates upon used user users uses using various verify version versions very
    wait waits want wants wasn't week weeks well were what when where which while whole whom
    whose will with within without won't word words work worked worker workers working works
    would write writes writing wrong year years yesterday your
  `.split(/\s+/),
);
export const is_usual = (word: string) => USUAL.has(word.toLowerCase());
/** The words of a title that can name its subject. */
export const telling_words = (title: string) =>
  bare(title)
    .split(/[ /]/)
    .filter((word) => word.length > 3 && !USUAL.has(word));
export const starts_word = (word: string) =>
  new RegExp(`\\b${word.replace(/[^\p{L}\p{N}]/gu, '.')}`, 'iu');

/** The pattern of a whole name, in each alphabet. */
export const whole = (name: string) =>
  `(?<![\\p{L}\\p{N}])${name.replace(/[^\p{L}\p{N}]/gu, '.')}(?![\\p{L}\\p{N}])`;

/** The same number of items from each part of a long list. */
export const spread = <T>(list: readonly T[], most: number): T[] =>
  list.length <= most
    ? [...list]
    : Array.from({ length: most }, (_, i) => list[Math.floor((i * list.length) / most)]!);
/** For a tile, which has no room for “18 hours 53 minutes”. */
export const narrow = (length: string) => length.replace(/ hours?/, 'h').replace(/ minutes?/, 'm');

/** “You’re right here”, “right after the turn” and “you’re right?” say something else. */
const RIGHT =
  /\byou(?:['’]re| are) (?:(?:absolutely|also|completely|entirely|exactly|quite|so|totally) )?right\b(?!\s*\?| (?:here|now|there|next|after|before|at|or)\b| in\b(?! that\b))/gi;
/** “I don’t think you’re right”, “if you’re right”, and a quotation of the words. */
const OTHER_SENSE =
  /\b(?:not|never|cannot|if|whether|unless|until|when|say|says|saying|said|you think)\b|n['’]t\b|["“‘'`]$/i;
export const says_you_are_right = (text: string) =>
  [...text.matchAll(RIGHT)].some(({ index }) => {
    const clause = text
      .slice(0, index)
      .split(/[.!?;:,\n—–]|\b(?:and|but|because|so)\b/)
      .at(-1)!;
    return !OTHER_SENSE.test(clause);
  });
