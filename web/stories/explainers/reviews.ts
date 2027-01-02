import { MONTHS } from "@wrapped/looks";
import { last, page, type Explainer, type Pick } from "../family";
import { DIRECTOR, JESTER, PRESS, SCENES } from "./reviews.scenes";
const m = MONTHS[5],
  [yellow, green, pink] = [
    m.tiles[2],
    m.tiles[3],
    ["#ff9fb8", "#17120d"] as [string, string],
  ];
const picks: Pick[] = [
  {
    name: "Things to choose from",
    kind: "side by side",
    thing: "house",
    colour: yellow,
    says: "When I must choose between things, show them side by side, with a picture and the price.",
  },
  {
    name: "Posts",
    kind: "as they will look",
    thing: "chat",
    colour: yellow,
    says: "Show me each post as it will look, above the Approve button.",
  },
  {
    name: "Numbers",
    kind: "as a chart",
    thing: "chart",
    colour: pink,
    says: "When a proposal is about numbers, show me a chart first.",
  },
  {
    name: "Film",
    kind: "right on the card",
    thing: "film",
    colour: pink,
    says: "Put the film on the card, so that I can watch it before I decide.",
  },
  {
    name: "Check the facts",
    kind: "before I see it",
    thing: "check",
    colour: green,
    says: "Let another agent check the facts before a proposal comes to me.",
  },
  {
    name: "Small things",
    kind: "without me",
    thing: "button",
    colour: green,
    says: "Small things do not need my review. Let the Manager decide them.",
  },
];
export const reviews: Explainer = {
  id: "reviews",
  title: "Shape your reviews",
  line: "See it your way before you say yes",
  cast: [DIRECTOR, PRESS, JESTER],
  picks,
  own: "When something waits for my review, show me ",
  card: {
    staff: [PRESS, DIRECTOR, JESTER],
    things: ["house", "film", "chart"],
    wall: "#e3a9b4",
  },
  pages: [
    page("sewing", SCENES.sewing, m.screens[0], {
      title: "Shape your reviews",
      turn: "A card that waits for your yes can look the way you want.",
    }),
    page("flats", SCENES.flats, m.cover, {
      title: "Compare things side by side.",
      turn: "Ask once for a photo and the rent of each home.",
    }),
    page("faces", SCENES.faces, m.screens[2], {
      title: "A review can hold almost anything.",
      turn: "A film, a chart, a choice, a post as it will look.",
    }),
    page("readers", SCENES.readers, m.screens[3], {
      title: "You choose who looks first.",
      turn: "An agent for the facts, a Manager for the taste, and then you.",
      note: "Or nobody, for the small things.",
    }),
    page("learns", SCENES.learns, m.screens[1], {
      title: "Your Manager learns what you like.",
      turn: "You ask once. After that, it makes your reviews that way by itself.",
    }),
    last(
      DIRECTOR,
      m.screens[6],
      {
        title: "How would you like to see it?",
        note: "Pick one, and it waits in your message to The Boss.",
      },
      picks,
      ["Something else", "tell any Manager what you want to see", "#f7c948"],
    ),
  ],
};
export default reviews;
