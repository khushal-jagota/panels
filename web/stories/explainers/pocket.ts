import { MONTHS } from "@wrapped/looks";
import { last, page, type Explainer, type Pick } from "../family";
import { BOSS, DIVER, DJ, SCENES, SUN } from "./pocket.scenes";
const m = MONTHS[6],
  [green] = [["#0f5a45", "#fff3e2"] as [string, string]];
const picks: Pick[] = [
  {
    name: "Slack",
    kind: "write to The Boss",
    thing: "chat",
    colour: green,
    opens: "settings/connections",
  },
  {
    name: "Telegram",
    kind: "write to The Boss",
    thing: "letter",
    colour: green,
    opens: "settings/connections",
  },
];
export const pocket: Explainer = {
  id: "pocket",
  title: "Staff in your pocket",
  line: "The Boss in Slack and Telegram",
  cast: [DIVER, DJ, SUN, BOSS],
  picks,
  own: "I want to write to you from Slack or Telegram. What do I do?",
  card: {
    staff: [DJ, DIVER, SUN],
    things: ["phone", "letter", "chat"],
    wall: "#9fc3dd",
  },
  pages: [
    page("pocket", SCENES.pocket, m.type, {
      title: "Staff in your pocket",
      turn: "The Boss is in Slack and in Telegram, too.",
    }),
    page("places", SCENES.places, m.screens[0], {
      title: "Write to The Boss where you already are.",
      turn: "It is the same chat everywhere.",
    }),
    page("buzz", SCENES.buzz, m.screens[6], {
      title: "The Boss can ask you there, too.",
      turn: "You answer, and the work goes on.",
    }),
    page("queue", SCENES.queue, m.screens[2], {
      title: "Say yes in the line for coffee.",
      turn: "Reviews come to the chat, with their buttons.",
    }),
    last(
      DIVER,
      m.screens[5],
      {
        title: "Where do you write?",
        note: "Pick one, and it opens in Settings.",
      },
      picks,
      ["Ask The Boss", "how to set it up", "#ffc83a"],
    ),
  ],
};
export default pocket;
