/**
 * Every page of the docs, in the order of the menu. The name of a page is its title, and other pages
 * link to it by this name. If the first page has the name of its group, it is the overview of the group,
 * and the name of the group in the menu opens it.
 */
export const GROUPS = [
  { title: "Start here", pages: ["Start here", "What Regular Staff is", "Install it", "Your first piece of work"] },
  { title: "Who does what", pages: ["Who does what", "The Boss", "Managers", "Workers"] },
  { title: "How work moves", pages: ["How work moves", "Tickets", "Stages", "Reviewers", "Review", "Talk to an agent", "Projects and code"] },
  { title: "Guides", pages: ["Ship a change to your code", "Find and fix a bug", "Start a large piece of work"] },
  { title: "How to get good work", pages: ["Write a good Brief", "Choose what to review", "Run many Workers at once"] },
  { title: "Using it", pages: ["Packages", "iPhone", "Notifications", "Your other devices", "More machines", "Cloud computers", "Schedules", "Shortcuts", "Self-improving staff"] },
  { title: "Your setup", pages: ["AI accounts", "Several accounts", "Connections", "Permissions", "Privacy and security", "Backups", "Costs and limits"] },
  {
    title: "Short answers",
    pages: [
      "Does my computer have to stay on?", "How is this different from Claude Code or Codex alone?",
      "Can I use my Claude or ChatGPT plan?", "Can I use it on Windows?", "Can two Workers break each other's work?",
      "How do I stop an agent?", "Does it release things without asking me?", "Is it free?",
    ],
  },
  { title: "Help", pages: ["When something goes wrong", "What is new", "Word list"] },
];

/**
 * These pages describe features that are not released. The website leaves them out, and a link to one is
 * plain text. A preview shows them. To publish a page, take its name out of this list.
 */
export const HELD = ["Several accounts", "Connections", "Cloud computers", "Self-improving staff"];
