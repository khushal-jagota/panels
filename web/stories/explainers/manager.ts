import { MONTHS } from "@wrapped/looks";
import { last, page, type Explainer, type Pick } from "../family";
import { BOSS, CAFE, MONDAY, SCENES, SITE } from "./manager.scenes";
const m = MONTHS[7],
  sky = MONTHS[6].screens[4],
  [yellow, teal, blue] = [
    m.tiles[2],
    m.tiles[1],
    ["#8fd0ee", "#17120d"] as [string, string],
  ];
const wants = (what: string) =>
  `I want a Manager for ${what}. Ask me what you need to know first.`;
const picks: Pick[] = [
  {
    name: "All my coding",
    kind: "a whole area",
    thing: "web",
    colour: blue,
    says: wants("all my coding"),
  },
  {
    name: "Money and bills",
    kind: "a whole area",
    thing: "coin",
    colour: blue,
    says: wants("money and bills"),
  },
  {
    name: "A move to a new city",
    kind: "a project",
    thing: "case",
    colour: yellow,
    says: wants("our move to a new city"),
  },
  {
    name: "A launch",
    kind: "a project",
    thing: "rocket",
    colour: yellow,
    says: wants("the launch"),
  },
  {
    name: "The numbers",
    kind: "every Monday",
    thing: "chart",
    colour: teal,
    says: wants("the numbers, every Monday morning"),
  },
  {
    name: "Customer mail",
    kind: "every morning",
    thing: "letter",
    colour: teal,
    says: wants("the customer mail, every morning"),
  },
];
export const manager: Explainer = {
  id: "manager",
  title: "What a Manager is for",
  line: "A project, or a whole area",
  cast: [BOSS, CAFE, MONDAY, SITE],
  picks,
  own: "I want a Manager for ",
  card: {
    staff: [CAFE, MONDAY, SITE],
    things: ["cup", "calendar", "web"],
    wall: "#d2af93",
  },
  pages: [
    page("boss", SCENES.boss, m.cover, {
      title: "What a Manager is for",
      turn: "You already know one: The Boss, who looks after everything.",
    }),
    page("handover", SCENES.handover, m.screens[0], {
      title: "Give a Manager something to own.",
      turn: "All your coding, or just one café.",
    }),
    page("area", SCENES.area, sky, {
      kicker: "It can be a whole area",
      title: "All your coding.",
      turn: "It knows the whole of it, and it has as many Workers as it needs.",
      note: "Also hiring, money, your health.",
    }),
    page("project", SCENES.project, m.screens[2], {
      kicker: "It can be one big project",
      title: "Open the café.",
      turn: "It splits the work into jobs and gives each one to a Worker.",
      note: "Also a launch, a move, a book.",
    }),
    page("recurring", SCENES.recurring, m.screens[1], {
      kicker: "It can be something that comes back",
      title: "What customers said this week.",
      turn: "It wakes up on Monday, and the answer is there.",
      note: "Also the numbers, the inbox, the news.",
    }),
    page("memory", SCENES.memory, m.screens[4], {
      title: "It learns your taste.",
      turn: "From what you send back, and from how you review.",
    }),
    page("reads", SCENES.reads, m.screens[7], {
      title: "So it can review more for you.",
      turn: "You choose what still comes to you.",
    }),
    page("direct", SCENES.direct, MONTHS[5].screens[4], {
      title: "You can go straight to a Worker, too.",
      turn: "Each one has its own chat.",
    }),
    last(
      BOSS,
      m.screens[6],
      {
        title: "What would you hand over?",
        note: "Pick one, and it waits in your message to The Boss.",
      },
      picks,
      ["Something else", "say it in your own words", "#ff7452"],
    ),
  ],
};
export default manager;
