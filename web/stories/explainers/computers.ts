import { MONTHS } from "@wrapped/looks";
import { last, page, type Explainer, type Pick } from "../family";
import { KETTLE, SCENES, TERM, WINGS } from "./computers.scenes";
const m = MONTHS[3],
  [green, gold, lilac] = [m.tiles[0], m.tiles[4], m.tiles[5]];
const picks: Pick[] = [
  {
    name: "A Mac",
    kind: "one line adds it",
    thing: "laptop",
    colour: gold,
    opens: "settings/machines",
  },
  {
    name: "A server",
    kind: "one line adds it",
    thing: "tower",
    colour: gold,
    opens: "settings/machines",
  },
  {
    name: "The cloud",
    kind: "set it up once",
    thing: "cloud",
    colour: lilac,
    opens: "settings/machines",
  },
  {
    name: "Who works where",
    kind: "ask The Boss",
    thing: "chat",
    colour: lilac,
    says: "I have more than one computer. Which work should run on which one?",
  },
];
void green;
export const computers: Explainer = {
  id: "computers",
  title: "More than one computer",
  line: "Each does what it is good at",
  cast: [TERM, KETTLE, WINGS],
  picks,
  own: "I want to add another computer. What are my options?",
  card: {
    staff: [TERM, KETTLE, WINGS],
    things: ["tower", "laptop", "cloud"],
    wall: "#b5cf9f",
  },
  pages: [
    page("three", SCENES.three, m.type, {
      title: "More than one computer",
      turn: "Your staff can work on all of them.",
    }),
    page("relay", SCENES.relay, m.screens[3], {
      title: "Each does what it is good at.",
      turn: "The server writes the code. The Mac builds the app.",
    }),
    page("board", SCENES.board, m.screens[6], {
      title: "All the work stays in one place.",
      turn: "One sidebar and one Review, wherever it runs.",
    }),
    page("fence", SCENES.fence, m.screens[1], {
      title: "Your computers talk in private.",
      turn: "Tailscale links only your own devices. Nothing stands on the open internet.",
    }),
    page("lid", SCENES.lid, m.screens[5], {
      title: "You can close the laptop.",
      turn: "The others go on. Its own work waits until you open it.",
    }),
    page("rent", SCENES.rent, m.screens[7], {
      title: "No second computer? Use the cloud.",
      turn: "Set it up once. After that, a computer comes when there is work, and leaves when it is done.",
      note: "It takes a Fly.io account. You pay Fly.io for the time that it runs.",
    }),
    last(
      KETTLE,
      m.screens[4],
      {
        title: "Which one joins?",
        note: "Pick one, and it opens in Settings.",
      },
      picks,
      ["Something else", "ask The Boss", "#c4dd5a"],
    ),
  ],
};
export default computers;
