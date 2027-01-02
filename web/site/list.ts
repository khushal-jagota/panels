import { AVATAR_CHARACTERS, AVATAR_COLOURS, AVATAR_EYES, current_colour, type AvatarColour } from "../../server/managers/logic/avatar";
import type { ListedPackage, Package } from "../../server/packages/contracts";
import type { ProposalStructure, StageDesign } from "../../server/tickets/logic/proposal_parts/contracts";
import { proposalText } from "../src/lib/packages/proposal";
import { EXAMPLE_GUIDES } from "./example_guides";
import { EXAMPLES, type Example } from "./examples";
import type { Look } from "./characters";

const LIST_WAIT_MS = 4000, PACKAGE_WAIT_MS = 10_000;
const LIST = "https://packages.regularstaff.com/packages";

export interface Card extends Look {
  id: string;
  official: boolean;
  title: string;
  line: string;
  workers: readonly string[];
  example: Example | null;
}
export interface Stage { proposal?: string; name: string; text: string; paired: boolean; ends: boolean; questions: readonly string[]; }
export interface Worker { name: string; line: string; model: string; guidance: string; stages: readonly Stage[]; }
export interface Inside {
  connections?:Package["connections"]; scripts?:Package["scripts"];
  how_it_works: string;
  responsible_for: string;
  workers: readonly Worker[];
  instructions: readonly { title: string; text: string }[];
}

export const example_cards: readonly Card[] = EXAMPLES.map((example) => ({
  ...example, official: true, workers: example.workers.map((worker) => worker.name), example,
}));
async function answer<Body>(url: string, wait_ms: number): Promise<Body> {
  const response = await fetch(url, { signal: AbortSignal.timeout(wait_ms) });
  if (!response.ok) throw new Error(`The list of ready Managers answered ${response.status}`);
  return await response.json() as Body;
}
const can_draw = ({ avatar, colour }: ListedPackage) =>
  (AVATAR_CHARACTERS as readonly string[]).includes(avatar.character)
  && (AVATAR_EYES as readonly string[]).includes(avatar.eyes)
  && (AVATAR_COLOURS as readonly string[]).includes(colour);
export function with_examples(listed: readonly ListedPackage[]): Card[] {
  const live = listed.filter(can_draw).map(({ ticket_types, ...card }): Card => (
    { ...card, avatar: card.avatar as Card["avatar"], colour: current_colour(card.colour as AvatarColour), workers: ticket_types, example: null }));
  const official = live.filter((card) => card.official);
  const ours = example_cards.map((example) => official.find((card) => card.id === example.id) ?? example);
  return [...ours, ...official.filter((card) => !ours.includes(card)), ...live.filter((card) => !card.official)];
}
export const read_cards = async () => with_examples((await answer<{ packages: ListedPackage[] }>(LIST, LIST_WAIT_MS)).packages);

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
function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("Part of this Manager’s description is not text");
  return value;
}
const optional_text = (value: unknown) => value === undefined || value === null ? "" : text(value);
interface LiveStage { structure?: ProposalStructure; design?: StageDesign; label: unknown; is_terminal: unknown; ownership_mode: unknown; instructions?: unknown; review_questions?: unknown[]; }
function live_stage(stage: LiveStage): Stage {
  return {
    name: text(stage.label), text: optional_text(stage.instructions), ends: stage.is_terminal === true,
    paired: stage.ownership_mode === "user",
    ...(stage.structure ? { proposal: proposalText(stage.structure, stage.design) } : {}),
    questions: (stage.review_questions ?? []).map(text),
  };
}
/** Throws when a part has the wrong type. */
export function inside_package(source: Package): Inside {
  return {
    ...(source.connections && {connections:source.connections}), ...(source.scripts && {scripts:source.scripts}),
    how_it_works: text(source.how_it_works),
    responsible_for: text(source.responsible_for),
    instructions: source.instructions.map((part) => ({ title: text(part.title), text: text(part.text) })),
    workers: source.ticket_types.map(({ line, definition }) => {
      const { default_model, default_reasoning_effort } = definition.profile as Record<string, unknown>;
      const model = optional_text(default_model), stages = (definition.stages as unknown as LiveStage[]).map(live_stage);
      if (!stages.length) throw new Error("One of this Manager’s Worker types has no stages");
      return {
        name: text(definition.label), line: text(line), guidance: optional_text(definition.guidance), stages,
        model: model && [model, optional_text(default_reasoning_effort)].filter(Boolean).join(" "),
      };
    }),
  };
}
export async function read_inside(card: Card): Promise<Inside> {
  if (card.example) return inside_example(card.example);
  return inside_package((await answer<{ package: Package }>(`${LIST}/${card.id}`, PACKAGE_WAIT_MS)).package);
}
