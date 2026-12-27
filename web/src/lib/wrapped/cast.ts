import { AVATAR_COLOURS } from "../../../../server/managers/logic/avatar";
import { chance, type Who } from "./draw";
import { MONTHS, type MonthLook } from "./looks";

/** What the player needs to choose the characters. `seed` is the same for the same person and the same time, so the cast stays.
 *  A home with its own staff gives them in `own`: they keep their faces, chance gives the order and the guests, and guests fill a small home. The month keeps its colours. */
export type Casting = { seed: number; habits?: string[]; jobs?: string[]; own?: Who[] };

/** One habit of the person brings one of these. The first one leads the staff and signs the review. */
const HABITS: Record<string, string[]> = {
  polite: ["daisy", "toadstool"], forgets: ["ghost", "wizard"], asks: ["owl", "sage"], leaves_alone: ["orbit", "headphones"],
  many_projects: ["racer", "wings"], one_thing: ["painter", "director"], reads: ["press", "diver"], is_right: ["jester", "officer"], short: ["terminal", "centurion"],
};
/** Who can do each kind of work. */
const JOBS: Record<string, string[]> = {
  reading: ["sage", "owl", "press", "wizard"], searching: ["owl", "diver", "press", "orbit"], writing: ["painter", "press", "director", "terminal"], commands: ["terminal", "racer", "officer", "wizard"],
  testing: ["officer", "centurion", "director", "jester"], git: ["centurion", "ghost", "wings", "kettle"], web: ["diver", "orbit", "flare", "wings"], helpers: ["jester", "headphones", "toadstool", "daisy"],
};
const ALL = [...new Set([...Object.values(HABITS), ...Object.values(JOBS)].flat())];
const NAMES: Record<string, string> = { press: "reporter", toadstool: "mushroom", headphones: "one with headphones", director: "film director", terminal: "computer", orbit: "planet", flare: "sun", kettle: "one in the hat", wings: "one with wings", sage: "philosopher" };
export const nameOf = (character: string) => NAMES[character] ?? character;
const EYES = ["deadpan", "deadpan", "skeptic", "round", "stern"];

function hue(colour: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16)), top = Math.max(r, g, b), low = Math.min(r, g, b), wide = top - low || 1;
  return (60 * (top === r ? (g - b) / wide : top === g ? 2 + (b - r) / wide : 4 + (r - g) / wide) + 360) % 360;
}
const HUES: Record<string, number> = { "colour-1": 330, "colour-2": 352, "colour-3": 22, "colour-4": 165, "colour-5": 198, "colour-6": 228, "colour-7": 254, "colour-8": 118, "colour-9": 292, "colour-10": 325, "colour-11": 208, "colour-13": 272, "colour-gold": 46, "colour-steel": 212, "colour-14": 338, "colour-15": 78, "colour-16": 262 };
const apart = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

export function cast({ seed, habits = [], jobs = [], own }: Casting, fixed?: number): { staff: Who[]; month: MonthLook } {
  let step = 0; const roll = () => chance((seed % 9973) + ++step * 3.7), pick = <T>(from: readonly T[]) => from[Math.floor(roll() * from.length)];
  const chosen = 1 + Math.floor(roll() * 12), look = fixed ?? chosen, base = MONTHS[look], wall = hue(base.cover.bg), taken = new Set<string>(), used: string[] = [];
  // The person decides the two habits, and chance decides between them.
  const lead = pick(HABITS[habits[roll() < .65 ? 0 : Math.min(1, habits.length - 1)]] ?? ALL);
  const dress = (character: string, first = false): Who => {
    taken.add(character); const free = AVATAR_COLOURS.filter((one) => HUES[one] !== undefined && !used.includes(one) && apart(HUES[one], wall) > (first ? 70 : 24));
    const far = free.map((one) => ({ one, far: Math.min(180, ...used.slice(-2).map((other) => apart(HUES[one], HUES[other]))) + roll() * 60 })).sort((a, b) => b.far - a.far);
    const colour = first ? pick(free) : far[0].one; used.push(colour); return { character, eyes: first ? "deadpan" : pick(EYES), colour };
  };
  const staff: Who[] = own ? own.map((who) => ({ who, at: roll() })).sort((a, b) => a.at - b.at).map(({ who }) => who) : []; for (const who of staff) { taken.add(who.character); used.push(who.colour); }
  if (!own) jobs.forEach((job, i) => { const free = (JOBS[job] ?? ALL).filter((one) => !taken.has(one) && one !== lead); staff.push(i ? dress(pick(free.length ? free : ALL.filter((one) => !taken.has(one)))) : dress(lead, true)); });
  while (own && staff.length < 5) staff.push(dress(pick(ALL.filter((one) => !taken.has(one))), !staff.length));
  const rest = ALL.filter((one) => !taken.has(one)).map((one) => ({ one, at: roll() })).sort((a, b) => a.at - b.at).slice(0, 5);
  return { staff, month: { ...base, extras: rest.map(({ one }) => { const who = dress(one); used.pop(); return [who.character, who.eyes, who.colour] as [string, string, string]; }) } };
}
