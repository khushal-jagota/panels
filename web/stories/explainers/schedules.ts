import { MONTHS } from "@wrapped/looks";
import { last, page, type Explainer, type Pick } from "../family";
import { GHOST, OWL, RACER, SCENES, WIZARD } from "./schedules.scenes";
const m = MONTHS[9],
  [purple, orange, sage] = [m.tiles[3], m.tiles[2], m.tiles[4]];
const picks: Pick[] = [
  {
    name: "My week",
    kind: "every Monday at 8",
    thing: "calendar",
    colour: purple,
    says: "Every Monday at 8, tell me what matters this week.",
  },
  {
    name: "What is left",
    kind: "every evening",
    thing: "moon",
    colour: purple,
    says: "Every evening at 6, tell me what is still open today.",
  },
  {
    name: "A price drops",
    kind: "as soon as it does",
    thing: "tag",
    colour: orange,
    says: "Watch a price for me, and tell me when it drops. Ask me which one.",
  },
  {
    name: "Angry mail",
    kind: "first in the line",
    thing: "letter",
    colour: orange,
    says: "Watch the customer mail, and tell me at once when somebody is angry.",
  },
  {
    name: "Stuck work",
    kind: "after one hour",
    thing: "bell",
    colour: sage,
    says: "Look for work that has been stuck for an hour, and get it moving.",
  },
  {
    name: "A bug report",
    kind: "with a fix ready",
    thing: "chat",
    colour: sage,
    says: "When a bug report comes in, let a Worker make a fix for me to approve.",
  },
];
export const schedules: Explainer = {
  id: "schedules",
  title: "Work that starts itself",
  line: "You say what wakes your staff",
  cast: [OWL, GHOST, RACER, WIZARD],
  picks,
  own: "Keep an eye on ",
  card: {
    staff: [RACER, OWL, WIZARD],
    things: ["letter", "moon", "bell"],
    wall: "#b9a4cf",
  },
  pages: [
    page("night", SCENES.night, m.screens[1], {
      title: "Your staff can start without you.",
      turn: "You say what must wake them.",
    }),
    page("watch", SCENES.watch, m.cover, {
      title: "When something happens, a Manager wakes up.",
      turn: "So you can stop checking.",
    }),
    page("triggers", SCENES.triggers, m.screens[0], {
      title: "Almost anything can wake it.",
      turn: "You choose.",
    }),
    page("judge", SCENES.judge, m.screens[4], {
      title: "It decides what matters now.",
      turn: "It does some things at once and keeps the rest for you.",
    }),
    page("chain", SCENES.chain, m.screens[2], {
      title: "One thing can set off the rest.",
      turn: "A bug report comes in at night. In the morning, the fix waits for your yes.",
    }),
    page("clock", SCENES.clock, m.screens[0], {
      title: "Work can also start at a set time.",
      turn: "Every morning at eight, or once in March.",
    }),
    last(
      OWL,
      m.screens[6],
      {
        title: "What should wake your staff?",
        note: "Pick one, and it waits in your message to The Boss.",
      },
      picks,
      ["Something else", "say what to look for, or when", "#eaa63a"],
    ),
  ],
};
export default schedules;
