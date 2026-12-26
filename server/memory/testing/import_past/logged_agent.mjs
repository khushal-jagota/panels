#!/usr/bin/env node
// Stands in front of the Claude program. It writes down what each question cost, and it keeps the
// answers about the words of the User, so that `check` can show which words did not count. It never
// gives an old answer: the memory asks two times who wrote a text, and compares both answers.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const {
  IMPORT_CLAUDE: real,
  IMPORT_LOG: log,
  IMPORT_ANSWERS: answers,
  IMPORT_PIECE: piece,
  ...env
} = process.env;
const args = process.argv.slice(2);
let text = '';
for await (const part of process.stdin) text += part;

const model = args[args.indexOf('--model') + 1];
const STARTS = {
  'You read work that is finished': 'reading',
  'A person wrote the messages below': 'writers',
  'An agent wrote a page about': 'second_reader',
  'Links are missing': 'links',
  'You rewrite the guidance': 'guidance',
  'Write the advice on': 'guidance',
};
const kind =
  Object.entries(STARTS).find(([start]) => text.startsWith(start))?.[1] ??
  (args.includes('--mcp-config') ? 'filing' : 'other');
const began = Date.now();
const finish = (out, code) => {
  let answer = {};
  try {
    answer = JSON.parse(out.trim().split('\n').at(-1));
  } catch {
    // An answer without JSON has no cost to read.
  }
  const { usage = {} } = answer;
  const failed = code !== 0 || answer.is_error === true;
  const row = {
    at: new Date(began).toISOString(),
    kind,
    model,
    dollars: answer.total_cost_usd ?? null,
    seconds: Math.round((Date.now() - began) / 1000),
    turns: answer.num_turns ?? null,
    input: usage.input_tokens ?? 0,
    from_cache: usage.cache_read_input_tokens ?? 0,
    to_cache: usage.cache_creation_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    failed,
  };
  appendFileSync(log, `${JSON.stringify(row)}\n`, { mode: 0o600 });
  if ((kind === 'reading' || kind === 'writers') && !failed && typeof answer.result === 'string') {
    const line = { piece: readFileSync(piece, 'utf8'), kind, answer: answer.result };
    appendFileSync(answers, `${JSON.stringify(line)}\n`, { mode: 0o600 });
  }
  process.stdout.write(out);
  process.exitCode = code;
};
const child = spawn(real, args, { stdio: ['pipe', 'pipe', 'inherit'], env });
let out = '';
child.stdout.on('data', (part) => (out += part));
child.stdin.on('error', () => {});
child.stdin.end(text);
process.on('SIGTERM', () => child.kill('SIGTERM'));
child.on('close', (code) => finish(out, code ?? 1));
