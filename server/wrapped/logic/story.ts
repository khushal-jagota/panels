import type { Line, MonthFacts, Screen, Story, WrappedPage } from '../contracts.ts';
import { LIMITS, screens_for } from '../recipe.ts';

/** One thing that is wrong with the words. The writer repairs it, or the page goes without it. */
export interface Fault {
  /** The fact of a screen, or `opening`, `ending`, `type`, `because` or `screens`. */
  readonly at: string;
  readonly says: string;
}

const NUMBER_WORD =
  /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen|twice|half|double|third|quarter)\b/i;
const straight = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[.,!?…]+$/g, '')
    .trim();

/** Puts in the values that the words name. */
export function fill(text: string, { facts }: MonthFacts): string {
  return text.replace(
    /\{([a-z_]+)\.([a-z_0-9]+)\}/g,
    (whole, id, key) => facts.find((fact) => fact.id === id)?.values[key] ?? whole,
  );
}

const words = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const fields = (value: unknown) =>
  (value !== null && typeof value === 'object' ? value : {}) as Record<string, unknown>;
/** The answer of a model in the right shape. What it left out is empty, and the check then says so. */
export function read_story(answer: string): Story {
  let found: unknown = null;
  try {
    found = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1));
  } catch {
    // Text without a JSON object is a story with nothing in it.
  }
  const { opening, ending, screens, type } = fields(found);
  const person = fields(type);
  return {
    opening: words(opening),
    ending: words(ending),
    screens: list(screens).map((item) => {
      const { fact, scene, lines, remarks } = fields(item);
      return {
        fact: words(fact),
        scene: words(scene) as Screen['scene'],
        lines: list(lines).map((line) => {
          const { size, text } = fields(line);
          return { size: words(size) as Line['size'], text: words(text) };
        }),
        ...(scene === 'hits' && { remarks: list(remarks).map(words) }),
      };
    }),
    type: {
      name: words(person.name),
      because: list(person.because).map(words),
      turn: words(person.turn),
    },
  };
}

/** Empty means that the home can show the words. */
export function faults_of(story: Story, facts: MonthFacts): Fault[] {
  const faults: Fault[] = [];
  const heard = facts.facts.flatMap((fact) => fact.heard ?? []);
  const known = new Set(
    [
      ...facts.said,
      ...facts.titles,
      ...heard.map((line) => line.replace(/^.*?: “|”$/g, '')),
      ...facts.facts.flatMap(({ says, values }) => [
        ...Object.values(values),
        ...[...says.matchAll(/“([^”]+)”/g)].map(([, quoted]) => quoted!),
      ]),
    ].map(straight),
  );
  const dates = new Set(heard.map((line) => line.split(':')[0]!));
  const check = (at: string, place: string, text: string, most: number) => {
    const wrong = (says: string) => faults.push({ at, says: `${place} ${says}` });
    if (!text) return void wrong('is empty.');
    const full = fill(text, facts);
    if (/[{}]/.test(full)) wrong(`names a value that does not exist: ${text}`);
    if (full.length > most) wrong(`has ${full.length} characters. The most is ${most}: ${full}`);
    let rest = text.replace(/\{[^}]*\}/g, ' ');
    for (const [quote, inside] of rest.matchAll(/[“"]([^”"]+)[”"]/g)) {
      if (inside!.trim() && !known.has(straight(inside!)))
        wrong(`quotes words that are not in the facts: ${quote}`);
      rest = rest.replace(quote, ' ');
    }
    for (const date of dates) rest = rest.replaceAll(date, ' ');
    if (/\d/.test(rest) || NUMBER_WORD.test(rest))
      wrong(`writes a number itself. Use a value by name: ${text}`);
    if (/[!—–]|\p{Extended_Pictographic}/u.test(rest))
      wrong(`has an exclamation mark, a dash or an emoji: ${text}`);
  };
  check('opening', 'opening', story.opening, LIMITS.opening);
  check('ending', 'ending', story.ending, LIMITS.ending);
  const screens = screens_for(facts.facts);
  if (story.screens.length !== screens)
    faults.push({ at: 'screens', says: `There must be exactly ${screens} screens.` });
  const seen = new Set<string>();
  for (const { fact: id, scene, lines, remarks } of story.screens) {
    const wrong = (says: string) => faults.push({ at: id, says: `${id} ${says}` });
    const fact = facts.facts.find((one) => one.id === id);
    if (!fact || seen.has(id)) {
      wrong('is not a fact here, or it comes twice.');
      continue;
    }
    seen.add(id);
    if (!fact.scenes.includes(scene)) wrong(`cannot have the scene ${scene}.`);
    if (lines.filter(({ size }) => size === 'title').length !== 1 || lines.length > 4)
      wrong('needs one title and at most three other lines.');
    for (const { size, text } of lines) {
      if (size === 'title' || size === 'turn' || size === 'note')
        check(id, `${id}, ${size}`, text, LIMITS[size]);
      else wrong(`has a line of the size ${size}.`);
    }
    if (scene !== 'hits') continue;
    if (remarks?.length !== 5) wrong('needs five remarks.');
    for (const remark of remarks ?? []) check(id, `${id}, remark`, remark, LIMITS.remark);
  }
  check('type', 'type.name', story.type.name, LIMITS.type);
  check('type', 'type.turn', story.type.turn, LIMITS.turn);
  if (story.type.because.length !== 3)
    faults.push({ at: 'because', says: 'type.because needs three lines.' });
  for (const line of story.type.because) check('because', 'type.because', line, LIMITS.because);
  return faults;
}

/** Fewer screens than this are not a page. */
const ENOUGH_SCREENS = 4;
/** The story without the lines that still have a fault. Null when too little is left. */
export function without_faults(story: Story, facts: MonthFacts): Story | null {
  const at = new Set(faults_of(story, facts).map((fault) => fault.at));
  if (at.has('type')) return null;
  const seen = new Set<string>();
  const screens = story.screens.filter(({ fact }) => {
    const is_good = !at.has(fact) && !seen.has(fact);
    seen.add(fact);
    return is_good;
  });
  const alone = (line: string) =>
    !faults_of({ ...story, type: { ...story.type, because: [line, line, line] } }, facts).some(
      (fault) => fault.at === 'because',
    );
  const because = story.type.because.filter(alone).slice(0, 3);
  if (screens.length < ENOUGH_SCREENS || because.length === 0) return null;
  return {
    opening: at.has('opening') ? 'Here is what happened.' : story.opening,
    ending: at.has('ending') ? `That was ${facts.name}.` : story.ending,
    screens: screens.slice(0, screens_for(facts.facts)),
    type: { ...story.type, because },
  };
}

/** The story as a person reads it, for the second writer. */
export function as_read(story: Story, facts: MonthFacts): string {
  const say = (text: string) => fill(text, facts);
  return [
    `Cover: ${say(story.opening)}`,
    ...story.screens.map(({ fact, scene, lines, remarks }) => {
      const answers = remarks ? ` Remarks: ${remarks.map(say).join(' | ')}` : '';
      return `[${fact}, ${scene}] ${lines.map(({ text }) => say(text)).join(' / ')}${answers}`;
    }),
    `[type] ${say(story.type.name)}: ${[...story.type.because, story.type.turn].map(say).join(' / ')}`,
    `End: ${say(story.ending)}`,
  ].join('\n');
}

const TILES = 6;
/** The page as the home saves it. The person can delete a Ticket later, and the page still opens. */
export function finished_page(story: Story, facts: MonthFacts, seed: number): WrappedPage {
  const say = (text: string) => fill(text, facts);
  const fact_of = (id: string) => facts.facts.find((fact) => fact.id === id)!;
  const [finished] = facts.numbers;
  return {
    month: facts.month,
    name: facts.name,
    staff: facts.staff,
    seed,
    opening: say(story.opening),
    ending: say(story.ending),
    screens: story.screens.map((screen) => ({
      ...screen,
      lines: screen.lines.map(({ size, text }) => ({ size, text: say(text) })),
      ...(screen.remarks && { remarks: screen.remarks.map(say) }),
      draws: fact_of(screen.fact).draws,
      lead: fact_of(screen.fact).cast ?? null,
    })),
    type: {
      name: say(story.type.name),
      because: story.type.because.map(say),
      turn: say(story.type.turn),
    },
    tiles: [
      [finished!.value, finished!.label] as [string, string],
      // The list of messages stands on its own screen, so it needs no tile.
      ...story.screens
        .filter(({ scene }) => scene !== 'hits')
        .map(({ fact }) => fact_of(fact).tile),
    ].slice(0, TILES),
  };
}
