/**
 * Every page of the docs, in the order of the menu. The name of a page is its title, and other pages
 * link to it by this name. If the first page has the name of its group, it is the overview of the group,
 * and the name of the group in the menu opens it.
 */
export const GROUPS = [
  { title: "Start here", pages: ["Start here", "What Regular Staff is", "What your staff can do", "Run many Workers at once", "Connections", "What you can connect", "WhatsApp and iMessage", "You set it up by talking", "How Regular Staff reduces cognitive load", "How Regular Staff writes to you", "How the work gets good", "How Regular Staff becomes more autonomous without you losing control", "Example workflows"] },
  { title: "Get started", pages: ["Install it", "Your first piece of work"] },
  { title: "How work moves", pages: ["How work moves", "Tickets", "Stages", "Tests that run and get repaired", "Failed checks on GitHub get repaired", "Reviewers", "Review", "See the change running", "Show a Worker your screen", "Talk to an agent", "Speak your messages", "Answer with a press", "Projects and code", "One job across several repositories"] },
  { title: "Who does what", pages: ["Who does what", "The Boss", "Managers", "The page of a Manager", "Workers", "The look of your staff"] },
  { title: "Guides", pages: ["Ship a change to your code", "Find and fix a bug", "Test your iPhone or Android app", "Start a large piece of work"] },
  { title: "How to get good work", pages: ["How involved do you want to be?", "Write a good Brief", "Choose what to review"] },
  { title: "Using it", pages: ["Managers to hire", "iPhone", "Android phone", "Notifications", "Your other devices", "More machines", "Cloud computers", "Claude's cloud and Codex Cloud", "Schedules", "Scripts that watch for you", "Shortcuts", "Your skills", "Self-improving staff"] },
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
        "Regular Staff and Claude desktop", "Regular Staff and ChatGPT with Codex", "Regular Staff and Conductor", "Regular Staff and Capy", "Regular Staff and T3 Code",
        "Regular Staff and Orca", "Regular Staff and Herdr", "Regular Staff and Warp", "Regular Staff and Paradev",
      ],
    },
  },
  { title: "Help", pages: ["When something goes wrong", "What is new", "Word list"] },
];

/**
 * What a search result and a browser tab call each page. It has the words that a person types who does
 * not know Regular Staff. The page itself keeps its own name. A page without a line here uses its name.
 */
/** @type {Record<string, string>} */
export const SEARCH_TITLES = {
  "Start here": "Regular Staff: run more AI agents with less of your time",
  "What Regular Staff is": "What is Regular Staff? A Mac app to run many AI agents",
  "What your staff can do": "What AI agents can do for you: code, email, marketing and more",
  "Connections": "Connect your AI agents to Gmail, GitHub and 1,700 services",
  "What you can connect": "Every service your AI agents can use, from Gmail to Shopify",
  "WhatsApp and iMessage": "AI agents for your WhatsApp and iMessage",
  "You set it up by talking": "Set up AI agents by talking to them",
  "How Regular Staff reduces cognitive load": "Manage many AI agents without the mental load",
  "How Regular Staff writes to you": "AI agents that write short, clear answers",
  "How the work gets good": "How AI agents check each other's work",
  "How Regular Staff becomes more autonomous without you losing control": "Autonomous AI agents that you stay in control of",
  "Example workflows": "AI agent workflows: examples for email, marketing and support",
  "Install it": "Install Regular Staff on a Mac, Linux or a server",
  "Your first piece of work": "Give your first task to an AI agent",
  "Who does what": "How to run many AI agents without managing each one",
  "The Boss": "The Boss: the AI agent that runs your other agents",
  "Managers": "Give one kind of work its own AI Manager",
  "The page of a Manager": "See what your AI agents are doing on one page",
  "Workers": "Workers: one AI agent for each task",
  "The look of your staff": "Give each AI agent its own look",
  "How work moves": "How a task moves from your message to done",
  "Tickets": "Tickets: tasks for AI agents",
  "Stages": "Stages: steps and approvals for AI agent work",
  "Tests that run and get repaired": "AI agents that run your tests and fix what fails",
  "Failed checks on GitHub get repaired": "AI agents that fix failed CI checks on GitHub",
  "Reviewers": "Choose who approves the work of your AI agents",
  "Review": "One inbox for everything your AI agents need from you",
  "See the change running": "Open a live preview of an AI agent's change",
  "Show a Worker your screen": "Show an AI agent your screen and point at the problem",
  "Talk to an agent": "Talk to a coding agent while it works",
  "Speak your messages": "Use your voice to talk to AI agents",
  "Answer with a press": "Answer an AI agent with one press",
  "Projects and code": "A separate copy of your code for each AI agent",
  "One job across several repositories": "One AI agent task across several GitHub repositories",
  "Ship a change to your code": "Ship a code change with Claude Code or Codex, step by step",
  "Find and fix a bug": "Find and fix bugs with AI agents",
  "Test your iPhone or Android app": "AI agents that test your iPhone or Android app",
  "Start a large piece of work": "Split a large project between AI agents",
  "How involved do you want to be?": "How much to review when AI agents write your code",
  "Write a good Brief": "How to write a good brief for an AI agent",
  "Choose what to review": "What to review when AI agents do the work",
  "Run many Workers at once": "Run many Claude Code and Codex agents at once",
  "Managers to hire": "Managers to hire in Regular Staff",
  "iPhone": "Manage AI agents from your iPhone",
  "Android phone": "Manage AI agents from your Android phone",
  "Notifications": "Get notified when an AI agent needs you",
  "Your other devices": "Use your AI agents from any device",
  "More machines": "Run AI agents on several computers",
  "Cloud computers": "Run Claude Code and Codex tasks on cloud computers",
  "Claude's cloud and Codex Cloud": "Run tasks in Claude's cloud or Codex Cloud",
  "Schedules": "Schedule AI agents to work without you",
  "Scripts that watch for you": "Start an AI agent when something happens",
  "Shortcuts": "Keyboard shortcuts",
  "Your skills": "Use the same skills in Claude Code, Codex and every agent",
  "Self-improving staff": "AI agents that learn how you like your work",
  "AI accounts": "Use Claude, ChatGPT and other AI accounts",
  "Several accounts": "Use several Claude or Codex accounts at once",
  "Permissions": "Permissions for Claude Code, Codex and other agents",
  "Privacy and security": "Privacy and security",
  "Backups": "Backups",
  "Costs and limits": "What it costs, and your Claude and Codex limits",
  "Does my computer have to stay on?": "Run AI agents with your laptop closed",
  "How is this different from Claude Code or Codex alone?": "Regular Staff vs Claude Code or Codex alone",
  "Can I use my Claude or ChatGPT plan?": "Can I use my Claude or ChatGPT plan? Yes",
  "Can I use it on Windows?": "Can I use Regular Staff on Windows? Yes, in the browser",
  "Can two Workers break each other's work?": "How several AI agents work on the same code at once",
  "How do I stop an agent?": "How to stop an AI agent",
  "Does it release things without asking me?": "Do AI agents release code without asking? You choose",
  "Is it free?": "Is Regular Staff free? Yes",
  "Regular Staff and AI bots": "Best AI bots and assistants that work for you, compared (2026)",
  "Regular Staff and coding apps": "Best apps to run many coding agents at once (2026)",
  "When something goes wrong": "Fix a problem with Regular Staff",
  "What is new": "What is new in Regular Staff",
  "Word list": "Word list",
  "Regular Staff and OpenClaw": "OpenClaw alternative: Regular Staff vs OpenClaw",
  "Regular Staff and Hermes Agent": "Hermes Agent alternative: Regular Staff vs Hermes Agent",
  "Regular Staff and Dots": "Dots alternative: Regular Staff vs Dots",
  "Regular Staff and Claude Duet": "Claude Duet alternative: Regular Staff vs Claude Duet",
  "Regular Staff and Muse": "Muse alternative: Regular Staff vs Muse",
  "Regular Staff and Manus": "Manus alternative: Regular Staff vs Manus",
  "Regular Staff and Lindy": "Lindy alternative: Regular Staff vs Lindy",
  "Regular Staff and Grok Bot": "Grok Bot alternative: Regular Staff vs Grok Bot",
  "Regular Staff and Paperclip": "Paperclip alternative: Regular Staff vs Paperclip",
  "Regular Staff and Claude desktop": "Claude desktop alternative: Regular Staff vs Claude desktop",
  "Regular Staff and ChatGPT with Codex": "Codex app alternative: Regular Staff vs ChatGPT with Codex",
  "Regular Staff and Capy": "Capy alternative: Regular Staff vs Capy",
  "Regular Staff and Conductor": "Conductor alternative: Regular Staff vs Conductor",
  "Regular Staff and T3 Code": "T3 Code alternative: Regular Staff vs T3 Code",
  "Regular Staff and Orca": "Orca alternative: Regular Staff vs Orca",
  "Regular Staff and Herdr": "Herdr alternative: Regular Staff vs Herdr",
  "Regular Staff and Warp": "Warp alternative: Regular Staff vs Warp",
  "Regular Staff and Paradev": "Paradev alternative: Regular Staff vs Paradev",
};

/** A shorter title for the menu. */
export const MENU_TITLES = { "Regular Staff and AI bots": "AI bots", "Regular Staff and coding apps": "Coding apps" };

/**
 * These pages describe features that are not released. The website leaves them out, and a link to one is
 * plain text. A preview shows them. To publish a page, take its name out of this list.
 */
export const HELD = [];

/** Pages that got a new name. The website sends the old address to the new one, so old links still work. */
export const MOVED = { "less-to-keep-in-your-head": "How Regular Staff reduces cognitive load" };
