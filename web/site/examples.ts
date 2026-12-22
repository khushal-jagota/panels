import type { AvatarCharacter, AvatarEyes, ManagerColour } from "../../server/managers/logic/avatar";

export interface ExampleWorker { name: string; line: string; does?: string; }
export interface Example {
  id: string;
  title: string;
  line: string;
  avatar: { character: AvatarCharacter; eyes: AvatarEyes };
  colour: ManagerColour;
  how_it_works: string;
  responsible_for: string;
  coming_soon: boolean;
  /** The wall screen and the lockers show the first four, with `does`. */
  workers: ExampleWorker[];
}

/**
 * The names and lines of our packages, for both pages. An official package in the live list
 * replaces the example with the same `id` on the packages page only.
 */
export const EXAMPLES: readonly Example[] = [
  {
    id: "coding",
    title: "Coding",
    line: "Turns your ideas into finished code.",
    avatar: { character: "terminal", eyes: "deadpan" },
    colour: "colour-4",
    how_it_works: "Splits an idea into pieces, gives each one to a Worker, and checks what comes back.",
    responsible_for: "The plan, the order of the work and its quality.",
    coming_soon: false,
    workers: [
      { name: "Coder", line: "Builds one change and proves that it works.", does: "Writes the code" },
      { name: "Debugger", line: "Finds out why something is broken, before anyone fixes it.", does: "Finds the cause" },
      { name: "Designer", line: "Shows you a screen before anyone builds it.", does: "Shows it first" },
      { name: "Explorer", line: "Works out a question that nobody can answer yet.", does: "Tests an idea" },
      { name: "Planner", line: "Splits a large piece of work between Workers." },
      { name: "Initiative reviewer", line: "Checks that the finished parts work as one." },
    ],
  },
  {
    id: "bug-fixing",
    title: "Bug fixing",
    line: "Finds errors early and fixes them.",
    avatar: { character: "ghost", eyes: "lizard" },
    colour: "colour-5",
    how_it_works: "Reads your logs and error reports each morning, finds the cause and brings you a tested fix.",
    responsible_for: "Every error that a customer can meet.",
    coming_soon: true,
    workers: [
      { name: "Error sorter", line: "Fetches new errors and puts them in order.", does: "Fetches errors" },
      { name: "Debugger", line: "Finds the first thing that went wrong.", does: "Finds the cause" },
      { name: "Coder", line: "Makes the smallest change that fixes it.", does: "Writes the fix" },
      { name: "Tester", line: "Tries to break the fix before it goes out.", does: "Proves it works" },
    ],
  },
  {
    id: "marketing",
    title: "Marketing",
    line: "Brings the right people to you.",
    avatar: { character: "painter", eyes: "stern" },
    colour: "colour-1",
    how_it_works: "Turns one piece of news into a plan, then makes the posts, the emails and the page for it.",
    responsible_for: "The plan, the dates and one clear message.",
    coming_soon: true,
    workers: [
      { name: "Copywriter", line: "Writes posts, pages and ads in your voice.", does: "Finds the words" },
      { name: "Ad tester", line: "Runs small ads and keeps what works.", does: "Keeps the best" },
      { name: "Email writer", line: "Writes emails that people want to open.", does: "Gets it opened" },
      { name: "Trend spotter", line: "Finds what your buyers talk about now.", does: "Looks ahead" },
    ],
  },
  {
    id: "reels",
    title: "Reels",
    line: "Turns one idea into a short video.",
    avatar: { character: "director", eyes: "spark" },
    colour: "colour-3",
    how_it_works: "Finds the hook, writes the script, cuts the video and adds the captions.",
    responsible_for: "The first three seconds, the cut and the calendar.",
    coming_soon: true,
    workers: [
      { name: "Hook writer", line: "Writes the first line that stops a thumb.", does: "Starts strong" },
      { name: "Scriptwriter", line: "Plans what we see and what we hear.", does: "Plans each shot" },
      { name: "Video editor", line: "Cuts the video until nothing can go.", does: "Cuts it tight" },
      { name: "Captioner", line: "Adds text for people without sound.", does: "Adds the text" },
    ],
  },
  {
    id: "support",
    title: "Support",
    line: "Answers customers while you sleep.",
    avatar: { character: "headphones", eyes: "joy" },
    colour: "colour-9",
    how_it_works: "Drafts an answer to each message, and tells you when many people have the same problem.",
    responsible_for: "Every open message, and the time that people wait.",
    coming_soon: true,
    workers: [
      { name: "Reply writer", line: "Drafts a clear answer to each message.", does: "Drafts replies" },
      { name: "Pattern finder", line: "Finds the problem behind many messages.", does: "Spots repeats" },
      { name: "Guide writer", line: "Writes the help page that saves a question.", does: "Explains it" },
      { name: "Refund clerk", line: "Checks each refund before you approve it.", does: "Knows the rules" },
    ],
  },
  {
    id: "research",
    title: "Research",
    line: "Finds out what is true, with sources.",
    avatar: { character: "diver", eyes: "round" },
    colour: "colour-11",
    how_it_works: "Turns a question into a plan, reads the sources and compares what they say.",
    responsible_for: "The sources, and what it could not find.",
    coming_soon: true,
    workers: [
      { name: "Source finder", line: "Finds the sources closest to the fact.", does: "Picks sources" },
      { name: "Reader", line: "Reads the sources from start to end.", does: "Reads it all" },
      { name: "Fact checker", line: "Checks each claim against its source.", does: "Tests claims" },
      { name: "Summarizer", line: "Turns long findings into one page.", does: "Keeps it short" },
    ],
  },
  {
    id: "newsletter",
    title: "Newsletter",
    line: "Gets each issue written and sent.",
    avatar: { character: "press", eyes: "joy" },
    colour: "colour-10",
    how_it_works: "Keeps ten ideas ready, turns the best one into a draft and checks every link.",
    responsible_for: "The ideas, the drafts and the dates.",
    coming_soon: true,
    workers: [
      { name: "Idea scout", line: "Keeps ten good ideas ready for you.", does: "Finds the topic" },
      { name: "Writer", line: "Turns the idea into a full draft.", does: "Writes it up" },
      { name: "Copy editor", line: "Cuts what does not help the reader.", does: "Cuts the rest" },
      { name: "Link checker", line: "Opens every link before you send.", does: "Opens each link" },
    ],
  },
  {
    id: "hiring",
    title: "Hiring",
    line: "Finds the right person for the job.",
    avatar: { character: "officer", eyes: "skeptic" },
    colour: "colour-6",
    how_it_works: "Writes the post, sorts the replies and prepares you for each talk.",
    responsible_for: "The dates, the questions and an answer for everyone.",
    coming_soon: true,
    workers: [
      { name: "Job writer", line: "Writes a post that the right person answers.", does: "Writes the post" },
      { name: "Talent scout", line: "Finds people who are not looking yet.", does: "Finds people" },
      { name: "Screener", line: "Reads each reply on the day it arrives.", does: "Sorts replies" },
      { name: "Interviewer", line: "Prepares the questions for each talk.", does: "Plans the talk" },
    ],
  },
];
