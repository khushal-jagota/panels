import { AVATAR_CHARACTERS, AVATAR_COLOURS, AVATAR_EYES } from "../../server/managers/logic/avatar";
import type { ListedPackage, Package } from "../../server/packages/contracts";
import { EXAMPLE_GUIDES } from "./example_guides";
import { EXAMPLES, type Example } from "./examples";
import type { Look } from "./characters";

const LIST = "https://packages.regularstaff.com/packages";

export interface Card extends Look {
  id: string;
  official: boolean;
  title: string;
  line: string;
  workers: readonly string[];
  example: Example | null;
}
export interface Stage { name: string; text: string; paired: boolean; ends: boolean; questions: readonly string[]; }
export interface Worker { name: string; line: string; model: string; guidance: string; stages: readonly Stage[]; }
export interface Inside {
  how_it_works: string;
  responsible_for: string;
  workers: readonly Worker[];
  instructions: readonly { title: string; text: string }[];
}

export const example_cards: readonly Card[] = EXAMPLES.map((example) => ({
  ...example, official: true, workers: example.workers.map((worker) => worker.name), example,
}));
async function answer<Body>(url: string): Promise<Body> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The list of packages answered ${response.status}`);
  return await response.json() as Body;
}
const can_draw = ({ avatar, colour }: ListedPackage) =>
  (AVATAR_CHARACTERS as readonly string[]).includes(avatar.character)
  && (AVATAR_EYES as readonly string[]).includes(avatar.eyes)
  && (AVATAR_COLOURS as readonly string[]).includes(colour);
export function with_examples(listed: readonly ListedPackage[]): Card[] {
  const live = listed.filter(can_draw).map(({ ticket_types, ...card }): Card => (
    { ...card, avatar: card.avatar as Card["avatar"], workers: ticket_types, example: null }));
  const official = live.filter((card) => card.official);
  const ours = example_cards.map((example) => official.find((card) => card.id === example.id) ?? example);
  return [...ours, ...official.filter((card) => !ours.includes(card)), ...live.filter((card) => !card.official)];
}
export const read_cards = async () => with_examples((await answer<{ packages: ListedPackage[] }>(LIST)).packages);

function inside_example(example: Example): Inside {
  const guide = EXAMPLE_GUIDES[example.id]!;
  return {
    ...example,
    instructions: guide.instructions,
    workers: example.workers.map(({ name, line }, index) => {
      const { guidance = "", stages } = guide.workers[index]!;
      return {
        name, line, guidance, model: "",
        stages: [
          ...stages.map((stage) => ({ paired: false, questions: [], ...stage, ends: false })),
          { name: "Done", text: "", paired: false, ends: true, questions: [] },
        ],
      };
    }),
  };
}
interface LiveStage { label: string; is_terminal: boolean; ownership_mode: string | null; instructions?: string; review_questions?: string[]; }
export function inside_package(source: Package): Inside {
  return {
    ...source,
    workers: source.ticket_types.map(({ line, definition }) => {
      const { default_model, default_reasoning_effort } = definition.profile as { default_model?: string; default_reasoning_effort?: string | null };
      return {
        name: definition.label, line,
        guidance: typeof definition.guidance === "string" ? definition.guidance : "",
        model: default_model ? [default_model, default_reasoning_effort].filter(Boolean).join(" ") : "",
        stages: (definition.stages as unknown as LiveStage[]).map((stage) => ({
          name: stage.label, text: stage.instructions ?? "", ends: stage.is_terminal,
          paired: stage.ownership_mode === "user" || stage.ownership_mode === "paired",
          questions: stage.review_questions ?? [],
        })),
      };
    }),
  };
}
export async function read_inside(card: Card): Promise<Inside> {
  if (card.example) return inside_example(card.example);
  return inside_package((await answer<{ package: Package }>(`${LIST}/${card.id}`)).package);
}
