/**
 * Every page of the docs, in the order of the menu. The name of a page is its title, and other pages
 * link to it by this name. If the first page has the name of its group, it is the overview of the group,
 * and the name of the group in the menu opens it.
 */
export const GROUPS = [
  { title: "Start here", pages: ["Start here", "What Regular Staff is", "What your staff can do", "Connections", "What you can connect", "You set it up by talking", "How Regular Staff reduces cognitive load", "How Regular Staff writes to you", "How the work gets good", "How Regular Staff becomes more autonomous without you losing control", "Example workflows"] },
  { title: "Get started", pages: ["Install it", "Your first piece of work"] },
  { title: "Who does what", pages: ["Who does what", "The Boss", "Managers", "The page of a Manager", "Workers", "The look of your staff"] },
  { title: "How work moves", pages: ["How work moves", "Tickets", "Stages", "Tests that run and get repaired", "Reviewers", "Review", "Talk to an agent", "Speak your messages", "Answer with a press", "Projects and code", "One job across several repositories"] },
  { title: "Guides", pages: ["Ship a change to your code", "Find and fix a bug", "Start a large piece of work"] },
  { title: "How to get good work", pages: ["Write a good Brief", "Choose what to review", "Run many Workers at once"] },
  { title: "Using it", pages: ["Packages", "iPhone", "Android phone", "Notifications", "Your other devices", "More machines", "Cloud computers", "Schedules", "Scripts that watch for you", "Shortcuts", "Self-improving staff"] },
  { title: "Your setup", pages: ["AI accounts", "Several accounts", "Permissions", "Privacy and security", "Backups", "Costs and limits"] },
  {
    title: "Short answers",
    pages: [
      "Does my computer have to stay on?", "How is this different from Claude Code or Codex alone?",
      "Can I use my Claude or ChatGPT plan?", "Can I use it on Windows?", "Can two Workers break each other's work?",
      "How do I stop an agent?", "Does it release things without asking me?", "Is it free?",
    ],
  },
  {
    title: "Compare",
    pages: ["Regular Staff and AI bots", "Regular Staff and coding apps"],
    // Pages that are not in the menu. The menu marks the page that they stand under.
    under: {
      "Regular Staff and AI bots": [
        "Regular Staff and OpenClaw", "Regular Staff and Hermes Agent", "Regular Staff and Dots", "Regular Staff and Claude Duet", "Regular Staff and Muse",
        "Regular Staff and Manus", "Regular Staff and Lindy", "Regular Staff and Grok Bot", "Regular Staff and Paperclip",
      ],
      "Regular Staff and coding apps": [
        "Regular Staff and Claude desktop", "Regular Staff and ChatGPT with Codex", "Regular Staff and Conductor", "Regular Staff and T3 Code",
        "Regular Staff and Orca", "Regular Staff and Herdr", "Regular Staff and Warp", "Regular Staff and Paradev",
      ],
    },
  },
  { title: "Help", pages: ["When something goes wrong", "What is new", "Word list"] },
];

/** A shorter title for the menu. */
export const MENU_TITLES = { "Regular Staff and AI bots": "AI bots", "Regular Staff and coding apps": "Coding apps" };

/**
 * These pages describe features that are not released. The website leaves them out, and a link to one is
 * plain text. A preview shows them. To publish a page, take its name out of this list.
 */
export const HELD = [];

/** Pages that got a new name. The website sends the old address to the new one, so old links still work. */
export const MOVED = { "less-to-keep-in-your-head": "How Regular Staff reduces cognitive load" };
