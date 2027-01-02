import { MONTHS } from "@wrapped/looks";
import { last, page, type Explainer, type Pick } from "../family";
import { DAISY, PAINTER, SCENES, TOAD } from "./pages.scenes";
const m = MONTHS[4],
  [yellow, teal, pink] = [m.tiles[0], m.tiles[1], m.tiles[4]];
const picks: Pick[] = [
  {
    name: "Numbers on top",
    kind: "on a Manager’s page",
    thing: "chart",
    colour: yellow,
    says: "Put the numbers at the top of a Manager’s page. Ask me which page and which numbers.",
  },
  {
    name: "A checklist",
    kind: "on a Manager’s page",
    thing: "check",
    colour: yellow,
    says: "Put a checklist on a Manager’s page with the steps that are left.",
  },
  {
    name: "This week’s post",
    kind: "as a button",
    thing: "button",
    colour: teal,
    says: "Put a button on a Manager’s page that starts this week’s post.",
  },
  {
    name: "Find a bug",
    kind: "as a button",
    thing: "web",
    colour: teal,
    says: "Put a button on a Manager’s page that asks me what is broken and starts a Worker on it.",
  },
  {
    name: "A calm last page",
    kind: "at the end of Review",
    thing: "moon",
    colour: pink,
    says: "Make the last page of Review calm, with the sea and nothing else.",
  },
  {
    name: "My week",
    kind: "at the end of Review",
    thing: "calendar",
    colour: pink,
    says: "Show my week as one chart on the last page of Review.",
  },
];
export const pages: Explainer = {
  id: "pages",
  title: "Pages are yours to change",
  line: "Say what you want to see",
  cast: [DAISY, TOAD, PAINTER],
  picks,
  own: "On a Manager’s page, show me ",
  card: {
    staff: [TOAD, DAISY, PAINTER],
    things: ["chart", "button", "check"],
    wall: "#a9cfcf",
  },
  pages: [
    page("moving", SCENES.moving, m.type, {
      title: "Pages are yours to change",
      turn: "Every Manager has one. Any part of it can move, go or be new.",
    }),
    page("asking", SCENES.asking, m.screens[0], {
      title: "Ask, and the page changes.",
      turn: "You say it in the chat. That is all.",
    }),
    page("button", SCENES.button, m.screens[1], {
      title: "Add your own buttons.",
      turn: "They stand on a Manager’s page, for the things that you ask for again and again.",
    }),
    page("does", SCENES.does, m.screens[3], {
      title: "One press can start real work.",
      turn: "A button can start a Worker, ask you something first, or wait until tomorrow.",
    }),
    page("last", SCENES.last, m.screens[7], {
      title: "The end of Review can be yours, too.",
      turn: "Ask The Boss for the last page that you want.",
      note: "On a computer.",
    }),
    last(
      PAINTER,
      m.screens[2],
      {
        title: "What would you change?",
        note: "Pick one, and it waits in your message to The Boss.",
      },
      picks,
      ["Something else", "say it in your own words", "#f29a8a"],
    ),
  ],
};
export default pages;
