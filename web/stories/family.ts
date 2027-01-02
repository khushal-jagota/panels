import type { Who } from "@wrapped/draw";
import type { Look } from "@wrapped/looks";
import { choose, type Scene, type Thing } from "./felt";
import type { Page } from "./player";

/** What a press on a card at the end does. `says` waits in the message to The Boss, and `opens` is the address of a page of the app. */
export type Pick = {
  name: string;
  kind: string;
  thing: Thing;
  colour: [background: string, ink: string];
} & ({ says: string } | { opens: string });
/** One explainer. To add one, write this and put it in the list in `server/sidebar/stories.ts`. */
export type Explainer = {
  id: string;
  title: string;
  line: string;
  /** Everyone who is in it, so that their felt loads first. */
  cast: Who[];
  /** The three staff and the three things on the card in the sidebar. */
  card: { staff: [Who, Who, Who]; things: [Thing, Thing, Thing]; wall: string };
  pages: Page[];
  picks: Pick[];
  /** What waits in the message to The Boss after the last card, for the person to finish. */
  own: string;
};
type Words = { title: string; turn?: string; note?: string; kicker?: string };
const words = ({ title, turn, note, kicker }: Words) =>
  `${kicker ? `<p class="k" data-at=".1">${kicker}</p>` : ""}<h1 data-at=".2" class="${title.length > 34 ? "long" : ""}">${title}</h1>${turn ? `<h2 data-at="1">${turn}</h2>` : ""}${note ? `<p class="n" data-at="${turn ? 1.7 : 0.6}">${note}</p>` : ""}`;
export const page = (
  name: string,
  scene: Scene,
  look: Look,
  text: Words,
): Page => ({ name, scene, look, html: `<div class="x">${words(text)}</div>` });
export const last = (
  host: Who,
  look: Look,
  text: Words,
  picks: Pick[],
  other: [name: string, kind: string, colour: string],
): Page => ({
  name: "choose",
  scene: choose(
    picks.map(({ thing }) => thing),
    host,
  ),
  look,
  html: `<div class="x">${words(text)}</div><div class="picks">${picks.map(({ name, kind, colour: [b, f] }, i) => `<a data-pick="${i}" data-at="${(0.25 + i * 0.08).toFixed(2)}" style="--b:${b};--f:${f}"><b>${name}</b><small>${kind}</small></a>`).join("")}<a class="else" data-pick="${picks.length}" data-at=".8" style="--b:${other[2]};--f:#17120d"><b>${other[0]}</b><small>${other[1]}</small></a></div>`,
});
