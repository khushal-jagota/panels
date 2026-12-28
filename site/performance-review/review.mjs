// Your performance review, by your coding agents.
//
//   node review.mjs              counts your work together, and prints what your agent needs to write the words
//   node review.mjs story.json   checks those words, and makes the page
//
// It opens only these files of this computer, and it only reads them:
//   .claude/history.jsonl   .claude/projects/**/*.jsonl
//   .codex/history.jsonl    .codex/sessions/**/*.jsonl   .codex/archived_sessions/**/*.jsonl
// It never opens sign-in files, keys, settings or your projects. It has no code for the network.
// It writes two files beside itself: facts.json and the page. words.mjs holds the rules for the
// words and the check of each quote. picks.mjs holds the rule of each story. strangers.mjs holds
// counts from public chats, to compare with. story.html holds the finished animations.

import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ai_forgot, character_of, i_dont_care, in_one_breath, own_phrase, project_that_waited, said_no_by_first_words, taking_so_long, times_of_no, who_is_right, who_you_are, words_for_one } from './picks.mjs';
import { STRANGERS } from './strangers.mjs';
import { bare, can_show, count, faults_of, fill, has_only_plain_words, read_story, recipe, spread } from './words.mjs';

const HOME = homedir(), HERE = dirname(fileURLToPath(import.meta.url));
const CLAUDE = process.env.CLAUDE_CONFIG_DIR || join(HOME, '.claude');
const CODEX = process.env.CODEX_HOME || join(HOME, '.codex');
const today = new Date(), YEAR = today.getFullYear() - (today.getMonth() === 0 ? 1 : 0); // In January, the year that ended.
const FROM = +new Date(YEAR, 0, 1), TO = +new Date(YEAR + 1, 0, 1), DAY = 86400000;
const PAGE = join(HERE, 'performance-review.html');

// ---------- 1. Read ----------

/** Each line of a file, in small pieces, so that a very large file fits in memory. */
function* lines(file) {
  const handle = openSync(file, 'r'), piece = Buffer.allocUnsafe(1 << 22);
  let rest = Buffer.alloc(0), size;
  while ((size = readSync(handle, piece)) > 0) {
    const all = Buffer.concat([rest, piece.subarray(0, size)]);
    let start = 0, end;
    while ((end = all.indexOf(10, start)) >= 0) { yield all.subarray(start, end); start = end + 1; }
    rest = all.subarray(start);
  }
  if (rest.length) yield rest;
  closeSync(handle);
}
const parse = (line) => { try { return JSON.parse(line.toString()); } catch { return {}; } };
const time_of = (line) => { const at = line.indexOf('"timestamp":"'); return at < 0 ? 0 : Date.parse(line.toString('latin1', at + 13, at + 37)) || 0; };
const in_year = (t) => t >= FROM && t < TO;
/** The records under a folder that changed since the year began. */
function records(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { withFileTypes: true }).flatMap((one) => {
    const path = join(folder, one.name);
    return one.isDirectory() ? records(path) : one.name.endsWith('.jsonl') && statSync(path).mtimeMs >= FROM ? [path] : [];
  });
}

/** The time of the first line that has one. */
function start_of(file) {
  const handle = openSync(file, 'r');
  try {
    for (const size of [1 << 16, 1 << 22]) { const piece = Buffer.allocUnsafe(size), t = time_of(piece.subarray(0, readSync(handle, piece, 0, size, 0))); if (t) return t; }
    return Infinity;
  } finally { closeSync(handle); }
}
/** A chat starts before its copies. So in this order the first one is always the real one, and the names of the files change nothing. */
const oldest_first = (files) => files.map((file) => ({ file, t: start_of(file) })).sort((a, b) => a.t - b.t || (basename(a.file) < basename(b.file) ? -1 : 1)).map((one) => one.file);

const said = [];                 // What the person typed: { by, t, text, project, chat }
const answered = [];             // What the agents wrote to the person: { by, t, text, chat }
const known = new Set();         // Chats whose words are already in a history file.
const seen = new Set();          // A copied chat repeats its old messages. Each one counts once.
const kept = new Set();          // Chats that still have the full record of the work.
const used = new Map();          // What each request to a model took, in tokens: { t, all, again }
let first = Infinity;            // When the records of the work start.
let gone = 0;                    // The last time of a chat of Claude Code that is deleted.
const at_time = (t) => { first = Math.min(first, t); };

const type_in = (t, text, project, chat) => { if (in_year(t) && typeof text === 'string' && text.trim()) said.push({ by: 'person', t, text: text.trim(), project: place(project), chat }); };
const answers = (t, text, chat) => { if (text?.trim()) answered.push({ by: 'agent', t, text: text.trim(), chat }); };
/** A copied chat repeats its requests, and one request has a line for each part of its answer. Each request counts once. */
const uses = (request, t, all, again) => { if (all > (used.get(request)?.all ?? 0)) used.set(request, { t: used.get(request)?.t ?? t, all, again }); };
/** The name of a project is the last part of its folder. */
const place = (folder) => (folder && folder !== HOME ? basename(folder.replace(/[\\/]+$/, '')) : '');

function read_claude() {
  for (const line of existsSync(join(CLAUDE, 'history.jsonl')) ? lines(join(CLAUDE, 'history.jsonl')) : []) {
    const one = parse(line);
    type_in(one.timestamp, one.display, one.project, one.sessionId); known.add(one.sessionId);
  }
  for (const file of oldest_first(records(join(CLAUDE, 'projects')))) {
    const helper = /[\\/]subagents[\\/]|[\\/]agent-/.test(file);
    for (const line of lines(file)) {
      const person = line.includes('"type":"user"');
      if ((!person && !line.includes('"type":"assistant"')) || line.includes('"type":"api-request')) continue;
      const t = time_of(line); if (!in_year(t)) continue;
      at_time(t); if (!person) claude_uses(line, t);
      if (helper || (person && line.includes('"tool_result"'))) continue;
      const one = parse(line), parts = one.message?.content ?? []; if (one.isSidechain) continue; kept.add(one.sessionId);
      if (one.type === 'user') {
        const text = typeof parts === 'string' ? parts : parts.filter((part) => part.type === 'text').map((part) => part.text).join(' ');
        if (one.isMeta) continue;
        const typed = !/^sdk|^panels/.test(one.entrypoint ?? '') && !/sdk|system/.test(one.promptSource ?? '') && !/^\s*[<[]/.test(text);
        if (typed && !known.has(one.sessionId) && !seen.has(one.uuid)) { seen.add(one.uuid); type_in(t, text, one.cwd, one.sessionId); }
      } else for (const part of parts) {
        const copy = `${one.message.id ?? one.uuid} ${part.text?.length}`; if (part.type !== 'text' || seen.has(copy)) continue;
        seen.add(copy); answers(t, part.text, one.sessionId);
      }
    }
  }
  // Claude Code deletes old chats first. So a chat without a record is a deleted one only if no older chat still has its record.
  const typed = said.filter((one) => known.has(one.chat) && !one.text.startsWith('/')), last = new Map(typed.map((one) => [one.chat, one.t]));
  const oldest = [...last].reduce((least, [chat, t]) => (kept.has(chat) ? Math.min(least, t) : least), Infinity);
  for (const one of typed) if (!kept.has(one.chat) && one.t < oldest) gone = Math.max(gone, one.t);
}
function claude_uses(line, t) {
  const at = line.lastIndexOf('"usage":{'), message = line.indexOf('"message":{'); if (at < 0) return;
  const numbers = line.toString('latin1', at, at + 900), of = (name) => Number(numbers.match(`"${name}":(\\d+)`)?.[1] ?? 0), again = of('cache_read_input_tokens');
  uses(line.toString('latin1', message, message + 400).match(/"id":"([^"]+)"/)?.[1] ?? t, t, of('input_tokens') + of('cache_creation_input_tokens') + again + of('output_tokens'), again);
}

function read_codex() {
  const typed_in = new Map(), past = [];
  for (const line of existsSync(join(CODEX, 'history.jsonl')) ? lines(join(CODEX, 'history.jsonl')) : []) { const one = parse(line); past.push(one); known.add(one.session_id); }
  for (const file of oldest_first([...records(join(CODEX, 'sessions')), ...records(join(CODEX, 'archived_sessions'))])) {
    let chat = '', oldest = '', project = '', by_person = false, helper = false;
    for (const line of lines(file)) {
      if (!/"(session_meta|user_message|UserMessage|assistant|token_count)"/.test(line.toString('latin1', 0, 700))) continue;
      const t = time_of(line), one = parse(line), what = one.payload ?? {}, item = what.item ?? {};
      if (one.type === 'session_meta') {
        oldest = what.id; if (chat) continue; // A copied chat holds the first lines of the old one too.
        chat = what.id; project = what.cwd; typed_in.set(chat, project); helper = !!what.source && typeof what.source === 'object'; by_person = /^(cli|vscode)$/.test(what.source ?? 'cli') && what.originator !== 'panels'; continue;
      }
      if (what.type === 'token_count') { const { total_token_usage: sum, last_token_usage: one } = what.info ?? {}; if (one) uses(`${oldest} ${sum?.total_tokens}`, t, one.total_tokens, one.cached_input_tokens); continue; }
      if (!in_year(t)) continue; at_time(t); kept.add(chat);
      const typed = what.type === 'user_message' || item.type === 'UserMessage';
      if (helper) continue; // It speaks with another agent, or copies the chat.
      const copy = `${what.type} ${what.call_id ?? what.id ?? one.timestamp}`; // A copied chat has new times and the old ids.
      if (seen.has(copy)) continue; seen.add(copy);
      if (typed) {
        const text = (what.message ?? (item.content ?? []).map((part) => part.text ?? '').join(' ')).split('## My request for Codex:').at(-1);
        if (by_person && !known.has(chat) && !/^\s*[<[]/.test(text)) type_in(t, text, project, chat);
      } else if (what.type === 'message') answers(t, (what.content ?? []).map((part) => part.text ?? '').join(' '), chat);
    }
  }
  for (const one of past) type_in(one.ts * 1000, one.text, typed_in.get(one.session_id), one.session_id);
}

// ---------- 2. Count ----------

const date = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
const short = (t) => date(t).replace(/([A-Z][a-z]{2})[a-z]+/, '$1'), short_name = (name) => (name.length > 22 ? `${name.slice(0, 21)}…` : name);
const low = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();
/** facts.json holds no names of folders, only their hashes, because a name can be a secret too. */
const trimmed = (name) => name.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''), hash = (name) => createHash('sha256').update(name).digest('hex');
/** The page shows one name to the person. It must not look like a key or a password. */
const looks_safe = (name) => can_show(name) && /^[\p{L} ._-]+$/u.test(name) && !/[b-df-hj-np-tv-xz]{5}/i.test(name) && !/^[a-f]{8,}$/i.test(name) && name.split(/[ ._-]+/).length < 4
  && name.split(/[ ._-]+/).every((part) => part.length < 16 && (part.length < 4 || /[aeiouy]|[^a-z]/i.test(part)));
const JOBS = ['reading', 'searching', 'writing', 'commands', 'testing', 'git', 'web', 'helpers']; // The staff of the page. Chance gives each job a character.
const number_of = (text) => [...text].reduce((all, letter) => Math.imul(all ^ letter.codePointAt(0), 16777619) >>> 0, 2166136261);

/** Claude Code deletes its records of the work after 30 days, but keeps the list of what you typed.
 *  So the page covers the time from which nine in ten messages still have their record: a year, some months, or December. */
function covered() {
  const typed = said.filter((one) => one.chat && known.has(one.chat) && !one.text.startsWith('/')); let from = first, lost = 0;
  if (typed.some((one) => !kept.has(one.chat))) {
    from = TO; for (let i = typed.length - 1; i >= 0; i--) { if (!kept.has(typed[i].chat)) lost++; if (lost <= (typed.length - i) * 0.1) from = typed[i].t; }
    from = Math.max(from, first === Infinity ? 0 : first);
  }
  const day = new Date(Math.min(from, TO - 1)), month = Math.min(11, day.getMonth() + (day.getDate() > 15 ? 1 : 0)); // A last bit of November is not a month.
  return { month, from: Math.max(from >= TO ? 0 : from, +new Date(YEAR, month, 1)), name: month === 0 ? String(YEAR) : month === 11 ? 'December' : `${short(+new Date(YEAR, month, 1)).slice(2)} to Dec` };
}

/** Large numbers in words: 842 million. */
const large = (n) => { const [size, name] = n >= 1e9 ? [1e9, ' billion'] : n >= 1e6 ? [1e6, ' million'] : [1, '']; return size === 1 ? count(Number(n.toPrecision(2))) : `${n / size < 10 ? Number((n / size).toFixed(1)) : count(Math.round(n / size))}${name}`; };
/** What the work took, from the day on which every chat still has its record. */
function tokens(page_from) {
  const next_day = new Date(gone); next_day.setHours(24, 0, 0, 0);
  const from = Math.max(page_from, gone && +next_day, Math.min(first, said[0]?.t ?? Infinity)), to = Math.min(TO - 1, Date.now()), rows = [...used.values()].filter((one) => one.t >= from && one.t <= to), sum = (name) => rows.reduce((all, one) => all + one[name], 0);
  const all = sum('all'), again = Math.floor((100 * sum('again')) / all), typed = said.filter((one) => one.t >= from && !one.text.startsWith('/')).reduce((n, one) => n + one.text.trim().split(/\s+/).length, 0), days = Math.floor((to - from) / DAY) + 1;
  if (!(all >= 1e6) || typed < 50 || days < 7) return null;
  const by_day = days <= 62, a = new Date(from), at = (t) => { const d = new Date(t); return by_day ? Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(a.getFullYear(), a.getMonth(), a.getDate())) / DAY) : d.getMonth() - a.getMonth(); };
  const towers = Array(at(to) + 1).fill(0); for (const one of rows) towers[at(one.t)] += one.all;
  const most = Math.max(...towers), best = towers.indexOf(most), top = by_day ? date(+new Date(a.getFullYear(), a.getMonth(), a.getDate() + best)) : new Date(YEAR, a.getMonth() + best, 1).toLocaleDateString('en-GB', { month: 'long' });
  const values = { all: large(all), for_each_word: `about ${large(all / typed)}`, most: large(most), best: top }, late = from > page_from + DAY;
  return { id: 'tokens', must: true, scenes: ['skyline'], tile: [values.all, late ? `tokens since ${short(from)}` : 'tokens'], values, draws: { days: towers, best, label: by_day ? short(+new Date(a.getFullYear(), a.getMonth(), a.getDate() + best)) : top.slice(0, 3) },
    good_words: 'You got through {tokens.all} tokens. / That is {tokens.for_each_word} for each word that you typed.',
    says: `The User got through ${values.all} tokens with the staff. That is ${values.for_each_word} for each word that the User typed in the same time. The most in one ${by_day ? 'day' : 'month'}: ${values.most}, ${by_day ? 'on' : 'in'} ${top}. The page says by itself, in a note, from when to when and what is counted. So write at most two lines.`,
    counted: `All that we read and wrote, ${short(from)} to ${short(to)}.${again >= 50 ? ` ${again} of 100 were read again from the cache.` : ''}` };
}

const MOST = 8; // A story has at most eight screens.
function review_facts() {
  said.sort((a, b) => a.t - b.t);
  const time = covered(), since = (from, lines) => lines.filter((one) => one.t >= from), has_words = (one) => !one.text.startsWith('/');
  const names = [...new Set(said.map((one) => one.project))].filter((name) => name.length > 2).map((name) => name.toLowerCase());
  const small = new Set(said.flatMap((one) => one.text.match(/(?<![\p{L}])\p{Ll}[\p{L}'’]*/gu) ?? []));
  const names_no_project = (text) => !names.some((name) => text.toLowerCase().includes(name) || bare(text).includes(name.replace(/[-_.]/g, ' ')));
  // The answer to a request for a password or a code can be plain words. It is never quoted.
  const asks = /passw|passcode|passphrase|\bpin\b|2fa|mfa\b|\botp\b|\bcodes?\b.{0,40}\b(?:sent|send|phone|text|app|mail|enter|paste)|\b(?:send|enter|paste|type|what).{0,40}\bcodes?\b|verif|one-time|recovery|seed|wallet|secret|\btokens?\b|\bkeys?\b|credential|log ?in|sign(?:ed|ing)?[ -]in|authenti/i, withheld = [], before = new Map();
  for (const one of [...said, ...answered].sort((a, b) => a.t - b.t)) { if (one.by === 'person' && before.get(one.chat)) withheld.push(low(one.text)); before.set(one.chat, asks.test(one.text)); }
  /** A quote is short, and each of its words is on the list of plain work words in words.mjs. It holds no name of a project, and no word that looks like a name. */
  const can_quote = (text) => text.length <= 90 && can_show(text) && has_only_plain_words(text) && /^[\p{L}\p{N} ,.'’?:;()-]+$/u.test(text) && !/\w\.\w/.test(text) && names_no_project(text) && !withheld.some((one) => one.includes(low(text)))
    && (text.match(/\p{Lu}[\p{L}'’]*/gu) ?? []).every((word, i) => /^I(['’]\w+)?$/.test(word) || (text.startsWith(word) && !i && small.has(word.toLowerCase())));
  /** picks.mjs makes a phrase only from its own list of small words, such as “if”, “maybe” or “possible”. With “I” or “they” it can still speak of a life: “my last day”. */
  const can_quote_phrase = (text) => can_show(text) && !/\b(?:i|me|my|myself|we|us|our|they|them|feel|good|better|need|want|day|two|off|since|having)\b/.test(text) && names_no_project(text);

  // Some stories compare the person with the agents. Both sides come from the same chats: the person typed there, and the record of the work is still there.
  const typed_there = new Set(since(time.from, said).filter((one) => kept.has(one.chat)).map((one) => one.chat));
  const both = (from) => [...since(from, said), ...since(from, answered)].filter(has_words).sort((a, b) => a.t - b.t), together = both(time.from).filter((one) => typed_there.has(one.chat));
  const seed = number_of(`${said[0]?.chat} ${time.name} ${YEAR}`); // The oldest message stays in the history, so the same person gets the same characters again.
  const own = since(time.from, said).filter(has_words), { lead } = character_of(own, STRANGERS, seed);

  /** The stories that need only the words of the person. */
  const from_words = (from) => { const typed = since(from, said), talk = typed.filter(has_words); return [
    own_phrase(talk, STRANGERS, can_quote_phrase), i_dont_care(talk), in_one_breath(both(from), can_quote), taking_so_long(talk), ai_forgot(typed), project_that_waited(said, { from, to: TO }, can_quote),
  ].filter(Boolean); };
  const near = [
    who_you_are(lead), who_is_right(together, can_quote), said_no_by_first_words(times_of_no(together)), words_for_one(together, can_quote),
    tokens(time.from), ...from_words(time.from),
  ].filter(Boolean);
  // First the time that the page covers. A story that is too small there can come from the older messages, and then the page says so.
  const start = Math.max(time.from, Math.min(said[0]?.t ?? Infinity, first)), older = said[0]?.t < time.from - 7 * DAY;
  const long = older ? from_words(said[0].t).filter((fact) => !near.some((one) => one.id === fact.id)).slice(0, Math.max(2, MOST - near.length)) : [];
  for (const fact of long) Object.assign(fact, { longer: true, says: `${fact.says} This one covers a longer time, since ${date(said[0].t)}. The page adds that by itself.` });

  const turn = seed % JOBS.length, jobs = [...JOBS.slice(turn), ...JOBS.slice(0, turn)];
  const facts = [...near, ...long].map((fact, i) => ({ ...fact, quotes_talk: true, cast: { job: jobs[i && 1 + ((i - 1) % (jobs.length - 1))] }, ...(fact.id === 'came_back' && { values: { ...fact.values, project: looks_safe(fact.values.project) ? short_name(fact.values.project) : 'one project' }, hidden: { project: 'one project' } }) }));
  const sentences = own.map((one) => one.text.replace(/\s+/g, ' ')).filter((text) => text.length >= 10 && text.split(' ').length >= 3 && can_quote(text));
  return {
    month: `${YEAR}-12`, name: time.name, staff: [], casting: { seed, lead: lead.character, jobs }, facts, titles: [], private_names: [], said: spread([...new Set(sentences)], 60),
    span: `${short(start)} to ${short(Math.min(TO - 1, Date.now()))}`, late_start: start > +new Date(YEAR, time.month, 1) + 7 * DAY ? short(start) : '', older: older ? date(said[0].t) : '',
    numbers: [{ label: 'messages from you', value: count(own.length) }], projects: [...new Set([...names, ...facts.flatMap((fact) => Object.keys(fact.hidden ?? {}).map((key) => fact.values[key].toLowerCase()))].map(trimmed).filter(Boolean))].map(hash),
  };
}

// ---------- 3. Two steps ----------

const setting = (facts) => ({
  title: (name) => `Your ${name}: your performance review, by your agents`,
  staff: `The User works with coding agents. They are the staff, and this is the performance review of the User. The page covers ${facts.span}.${/^\d/.test(facts.name) ? '' : ' It does not cover the year, so do not write “year”.'}`,
  scenes: { sign: 'a hanging sign turns over, once for each question, in order.', grid: 'one square for each time that the User said no. The ones in which the staff gave in turn a bright color.', spotlight: 'five characters in a row. A light finds the character of the User, who is also the reviewer.', skyline: 'one tower for each day, or for each month. A sun stands behind the highest one.' },
});

if (!process.argv[2]) {
  const size = [join(CLAUDE, 'projects'), join(CODEX, 'sessions')].flatMap(records).reduce((sum, file) => sum + statSync(file).size, 0) / 1e9;
  if (size > 2) console.error(`Reading ${size.toFixed(0)} GB of records. This takes a few minutes.`);
  read_claude(); read_codex();
  const facts = review_facts();
  const [{ value: typed }] = facts.numbers;
  if (facts.facts.length < 3 || typed === '0') { console.log(`There is not enough of ${facts.name} on this computer for a good story yet: ${typed} messages. Tell the person that, and stop.`); process.exit(); }
  writeFileSync(join(HERE, 'facts.json'), JSON.stringify(facts, null, 1));
  const see = { darwin: 'open', win32: 'start' }[process.platform] ?? 'xdg-open';
  console.log(`${recipe(facts, { faults: [] }, setting(facts))}
# How to finish
You have all that you need. Do not read or search other files. Use each scene at most once, and at most three lines on a screen.
Judge each line of the User before you quote it, because the page is made to be shown to strangers. Leave it out if a stranger can learn from it anything about the life, the health, the money or the people of the User. If you are not sure, leave it out.
Before you write, read your draft once as a sharp editor who sees it for the first time. Throw out what does not surprise.
Then use one command: write the JSON object to ${join(HERE, 'story.json')}, run \`node "${join(HERE, 'review.mjs')}" "${join(HERE, 'story.json')}"\`, and if it says that the page is ready, open it with \`${see} "${PAGE}"\`.
If the check finds faults, change only what it names, and run it again.
At the end tell the User where the page is, in one or two sentences. Do not retell the story.`);
} else {
  const facts = JSON.parse(readFileSync(join(HERE, 'facts.json'), 'utf8')), story = read_story(readFileSync(process.argv[2], 'utf8'));
  const wrong = faults_of(story, facts).map((fault) => fault.says), scenes = (story.screens ?? []).map((one) => one.scene), words = JSON.stringify(story).toLowerCase();
  for (const scene of new Set(scenes.filter((one, i) => scenes.indexOf(one) !== i))) wrong.push(`Two screens have the scene ${scene}. Take another fact for one of them.`);
  for (const screen of story.screens ?? []) { const most = facts.facts.find((fact) => fact.id === screen.fact)?.counted ? 2 : 3; if (screen.lines?.length > most) wrong.push(`${screen.fact} has more than ${count(most)} lines.`); }
  const parts = [...words.matchAll(/[\p{L}\p{N}]+/gu)], known_names = new Set(facts.projects), found_names = new Set();
  parts.forEach((part, i) => { for (const last of parts.slice(i, i + 8)) { const name = words.slice(part.index, last.index + last[0].length); if (known_names.has(hash(name))) found_names.add(name); } });
  for (const name of found_names) wrong.push(`The words name a project or a file of the User. Take the name out: ${name}`);
  const of = (id) => facts.facts.find((fact) => fact.id === id), plain = (text) => text.replace(/[“"][^”"]*[”"]/g, '');
  if (!/^\d/.test(facts.name) && /\byears?\b/i.test(plain([story.opening, story.ending, JSON.stringify(story.type).replaceAll('"', ' '), ...(story.screens ?? []).flatMap((one) => [...(one.lines ?? []).map((line) => line.text), ...(one.remarks ?? [])])].join(' ').replace(/\{[^}]*\}/g, '')))) wrong.push(`The page covers ${facts.span}. Do not write “year”.`);
  for (const fact of facts.facts) if (fact.longer && [story.opening, story.ending, JSON.stringify(story.type)].join(' ').includes(`{${fact.id}.`)) wrong.push(`${fact.id} covers a longer time than ${facts.name}. Use it only on its own screen.`);
  if (/\breview(?:er|ed)\b/i.test(story.opening)) wrong.push('opening says who the reviewer is. The screen of the character tells it first. Write another line, or leave the opening empty.');
  if (wrong.length) { console.log(`The check found faults:\n- ${wrong.join('\n- ')}`); process.exit(1); }

  // A private name becomes [[0]]. The page shows the name, and a shared picture says "one project".
  const names = [], cover = facts.facts.map((fact) => ({ ...fact, values: { ...fact.values, ...Object.fromEntries(Object.entries(fact.hidden ?? {}).map(([key, shared]) => [key, `[[${names.push([fact.values[key], shared]) - 1}]]`])) } }));
  const say = (text) => fill(text, { facts: cover });
  // The shared picture has room for six numbers, and a fact that must be there keeps its place.
  const tiled = story.screens.filter((one) => !of(one.fact).longer && one.fact !== 'character'); while (tiled.length > 5) tiled.splice(tiled.findLastIndex((one) => !of(one.fact).must), 1);
  const page = {
    month: facts.month, name: facts.name, names, staff: [], casting: facts.casting, opening: say(story.opening), ending: say(story.ending),
    words: { kicker: `Your performance review, ${facts.span}.`, word: 'performance-review', credit: 'Reviewed by the {lead}', title: 'Your performance review', address: 'regularstaff.com/review', call: 'Get yours. You only need Claude Code or Codex.', how: 'Paste one text into Claude Code or Codex to find out.' }, last: facts.late_start ? `Your ${facts.name}, since ${facts.late_start}` : '',
    screens: story.screens.map((one) => ({ fact: one.fact, scene: one.scene, draws: of(one.fact).draws, lead: of(one.fact).cast ?? null, remarks: one.remarks?.map(say),
      lines: [...one.lines.map((line) => ({ size: line.size, text: say(line.text) })), ...(of(one.fact).longer ? [{ size: 'note', text: `Since ${facts.older}.` }] : []), ...(of(one.fact).counted ? [{ size: 'note', text: of(one.fact).counted }] : [])] })),
    type: { name: say(story.type.name), because: story.type.because.map(say), turn: say(story.type.turn) },
    tiles: [[facts.numbers[0].value, facts.numbers[0].label], ...tiled.map((one) => of(one.fact).tile)],
  };
  writeFileSync(PAGE, readFileSync(join(HERE, 'story.html'), 'utf8').replace('"YOUR YEAR"', () => JSON.stringify(page).replaceAll('<', '\\u003c')));
  console.log(`The page is ready: ${PAGE}`);
}
