import type { MemoryChoices, MemoryProblem, ProblemWords } from './contracts.ts';

/** Rounded so that the two never look the same. */
const free_ram = (free_bytes: number, needed_bytes: number): string =>
  `It has ${(Math.floor(free_bytes / 1e8) / 10).toFixed(1)} GB of free memory (RAM), and this needs ${(Math.ceil(needed_bytes / 1e8) / 10).toFixed(1)} GB.`;

/** What a person reads about a problem. The web and the iPhone app both show these sentences. */
export function problem_words(problem: MemoryProblem, choices: MemoryChoices): ProblemWords {
  const day = (time: string) =>
    new Date(time).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      timeZone: choices.time_zone,
    });
  const words = (title: string, text: string, setup_text?: string): ProblemWords => ({
    title,
    text,
    setup_text: setup_text ?? 'The memory could not start. Nothing was read.',
  });
  switch (problem.kind) {
    case 'not_in_package':
      return words('Learning has stopped: this installation does not have its programs.', '');
    case 'signed_out':
      return words(
        `Learning has stopped: ${problem.agent_label} is signed out.`,
        'Sign in under Backends, then try again.',
        `${problem.agent_label} is not signed in on the home machine. Nothing was read.`,
      );
    case 'did_not_answer':
      return words(
        `Learning has stopped: ${problem.agent_label} did not answer.`,
        '',
        `${problem.agent_label} did not answer on the home machine. Nothing was read.`,
      );
    case 'no_account':
      return words(
        `Learning has stopped. The saved account for ${problem.agent_label} is missing.`,
        'Choose an account in the memory model settings. Searches and saves still work.',
        `Choose an available account for ${problem.agent_label}.`,
      );
    case 'usage_limit':
      return words(
        'Learning waits for an account with room.',
        `${problem.said} The work goes on by itself when there is room again. Nothing is lost.`,
        `${problem.said} Nothing was read.`,
      );
    case 'no_model':
      return words(
        'Learning has stopped: its agent has no model for this.',
        'Choose two models here. Regular Staff still searches and saves what it knows.',
        'An agent does not have the chosen model now. Nothing was read.',
      );
    case 'did_not_start':
      return words(
        problem.copied_at === null
          ? 'Learning has stopped: it could not start.'
          : `Learning has stopped: the copy of the memory from ${day(problem.copied_at)} did not load.`,
        'Regular Staff tries again each minute.',
      );
    case 'disk_is_full':
      return words(
        'Learning has stopped: the disk of the home machine is almost full.',
        'The memory needs 1 GB of free space. Regular Staff tries again each minute.',
        'The home machine does not have enough free disk space. The memory needs 1 GB. Nothing was read.',
      );
    case 'programs_did_not_come':
      return words(
        'Learning has stopped: the home machine could not download its programs.',
        'Check its internet connection. Regular Staff tries again later by itself.',
        'The home machine could not download the programs of the memory. Check its internet connection. Nothing was read.',
      );
    case 'programs_are_damaged':
      return words(
        'Learning has stopped: the file with its programs was damaged.',
        'Regular Staff deleted it. Nothing of it was started. "Try again" downloads it again.',
        'The file with the programs of the memory was damaged, so Regular Staff deleted it. Nothing of it was started, and nothing was read.',
      );
    case 'too_little_ram': {
      const ram = free_ram(problem.free_bytes, problem.needed_bytes);
      return words(
        'Learning has stopped: the home machine has too little free memory (RAM).',
        `${ram} Regular Staff tries again each minute. Your notes are safe.`,
        `The home machine is too full now. ${ram} Nothing was started.`,
      );
    }
    case 'old_copy':
      return words(
        problem.copied_at === null
          ? 'The backup has no copy of the memory yet.'
          : `The backup has an older copy of the memory, from ${day(problem.copied_at)}.`,
        choices.enabled
          ? 'The memory itself works. The next backup tries again.'
          : 'A new copy needs the memory on.',
      );
    case 'night_failed':
      return words(
        'The last night did not finish.',
        'It runs again at its next time. Your agent can be at its usage limit.',
      );
  }
}
