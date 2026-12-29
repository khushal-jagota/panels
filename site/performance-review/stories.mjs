// The stories that only this person has. The agent of the person finds them in the outline of the year, and names the
// messages that prove each one. This file makes the outline, looks a thing up, and works out each number from those messages.

import { has_secret, is_unsure, strange_name } from './secrets.mjs';
import { bare, can_show_title, count, is_usual, one_line, spread, unit } from './words.mjs';

const DAY = 86_400_000;
const low = (text) => text.toLowerCase().replace(/[’‘`]/g, "'");
const cut = (text, most) => (text.length > most ? `${text.slice(0, most - 1).replace(/\s+\S*$/, '')}…` : text);
export const date_of = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
const stamp = (t) => { const d = new Date(t), two = (n) => String(n).padStart(2, '0'); return `${d.getDate()} ${d.toLocaleDateString('en-GB', { month: 'short' })} ${two(d.getHours())}:${two(d.getMinutes())}`; };
const day_number = (t) => { const d = new Date(t); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); };
const month_of = (t) => new Date(t).toLocaleDateString('en-GB', { month: 'long' });

// ---------- What the agent may read ----------

/** A sentence about health, money, family, mail or keys goes out before the agent sees it. Numbers are allowed here, because “version 4” can be a story. */
const is_open = (text) => !PLACE.test(text) && !/\d[\d.,]*k?\s?(?:a|per|\/)\s?(?:month|week|year|hour|night|head)\b|\d\s?(?:quid|bucks|grand|eur|gbp|usd|p\b)|\d%\s?off/i.test(text) && can_show_title(text.replace(/\b\d{1,4}\b/g, ''));
const without_private = (text) => {
  const parts = text.split(/(?<=[.!?\n])\s+|\n+/).map((part) => part.trim()).filter(Boolean);
  const open = parts.filter(is_open); return { text: one_line(open.join(' ')), all: open.length === parts.length };
};
/** A street with a number is where somebody lives. */
const PLACE = /\b\d{1,4}[a-z]? (?:\p{Lu}[\p{L}'’]+ ){1,3}(?:street|st|road|rd|lane|ln|avenue|ave|close|drive|way|court|place|row|terrace|gardens)\b/iu;
/** Each message that the person typed, with an id. A pasted log or a page of code stays out. */
export function moments_of(said, answered) {
  const after = new Map(); for (const one of answered) (after.get(one.chat) ?? after.set(one.chat, []).get(one.chat)).push(one);
  // A program that starts agents types the same long message into many chats of one week. That is not the person.
  const chats = new Map(), seen = new Set(), typed = new Map(); for (const one of said) { const key = bare(one.text).slice(0, 200); if (key.split(' ').length > 5) (typed.get(key) ?? typed.set(key, []).get(key)).push(one); }
  const by_program = (one) => new Set((typed.get(bare(one.text).slice(0, 200)) ?? []).filter((other) => Math.abs(other.t - one.t) < 7 * DAY).map((other) => other.chat)).size > 3;
  return said.filter((one) => !one.text.startsWith('/') && is_open((one.project ?? '').replace(/[-_.]/g, ' ')) && !by_program(one) && !seen.has(`${one.t} ${one.text}`) && seen.add(`${one.t} ${one.text}`)).map((one) => {
    const { text } = without_private(one.text.replace(/```[^]*?(?:```|$)/g, ' ').replace(/https?:\/\/\S+/g, ' ').slice(0, 4000)), chat = chats.get(one.chat) ?? chats.set(one.chat, `c${chats.size + 1}`).get(one.chat);
    const next = after.get(one.chat)?.findLast?.((line) => line.t > one.t && line.t < one.t + 12 * 3600_000 && !said.some((other) => other.chat === one.chat && other.t > one.t && other.t <= line.t));
    return { t: one.t, chat, project: one.project, text, ...(next && { answer: cut(without_private(next.text.slice(-1500)).text, 200) }) };
  }).filter((one) => one.text).map((one, i) => ({ id: `m${i + 1}`, ...one }));
}

/** The User's own saved changes (commits) of each project, with an id. A title that can be private, or can hold a name, goes out, and its day stays. */
export function changes_of(projects) {
  const open = (title) => { const text = one_line(title.replace(/\s*\(#\d+\)$/, '').slice(0, 160)); return text && !has_secret(title) && !is_unsure(title) && is_open(text) && !/@/.test(text) && !low(text).split(/[^\p{L}]+/u).some((word) => PEOPLE.has(word)) ? text : ''; }; let n = 0;
  return projects.filter(({ name }) => is_open(name.replace(/[-_.]/g, ' ')) && !strange_name(name)).map(({ name, older, commits, tags }) => ({ name, older, tags: tags.filter(({ tag }) => open(tag) && !strange_name(tag)), list: commits.filter((one) => !one.joins).map((one) => ({ id: `g${++n}`, t: one.t, title: open(one.title) })) })).filter(({ list }) => list.length);
}
/** A message or a saved change, by its id. */
export const find = ({ moments, changes = [] }, id) => { if (/^m\d+$/.test(id)) return moments[Number(id.slice(1)) - 1]; for (const { name, list } of changes) { const one = list[Number(String(id).slice(1)) - Number(list[0].id.slice(1))]; if (one?.id === id) return { ...one, project: name, change: true, text: one.title || 'a saved change' }; } };

// ---------- The outline ----------

const words_in = (text) => new Set(low(text).match(/\p{L}[\p{L}'-]{2,}/gu) ?? []);
const SIGNS = {
  'Things that ended, went out or came back': /\b(?:live|launch\w*|publish\w*|submitt?\w*|approved|accepted|rejected|declined|shipped|released?|printed|sent (?:it|them|off)|handed in|signed|booked|finished|it works|works now|done with|we (?:did it|won|got it)|sold|opened|opening|first (?:customer|user|order|reader|guest|sale|one)|app store|went out|deadline|cancel\w*)\b/,
  'Names and titles': /\b(?:re-?nam\w*|names?|called?|call it|title|domain|slogan|logo|new name|working title)\b/,
  'Going back, starting again, changes of mind': /\b(?:go(?:ing)? back|back to|put (?:it|that|them) back|the (?:first|old|original|previous|last) (?:one|version|draft)|undo|revert\w*|start(?:ing)? (?:again|over)|from scratch|scrap|throw\w*|delete (?:it|all|everything)|changed my mind|never ?mind|forget (?:it|that|about)|instead|no longer|not any ?more|again|another (?:one|version|go)|version \w+|v\d+|final\w*)\b/,
  'Strong words': /\b(?:love|hate|perfect|wow|amazing|beautiful|finally|ages|forever|ridiculous|horrible|ugly|boring|insane|crazy|favou?rite|proud|weird|annoying|dream|never again|please just|still)\b/,
};
/** Everything that can be a story, short. Each line starts with the id of its message. */
export function outline(moments, work, changes = [], room = 1) {
  const show = (one, most = 150) => `${one.id} ${stamp(one.t)} [${one.project || 'home'}] ${cut(one.text, most)}`, parts = [], add = (title, lines) => { if (lines.length) parts.push(`## ${title}\n${lines.join('\n')}`); };
  const by = (key) => { const all = new Map(); for (const one of moments) (all.get(one[key]) ?? all.set(one[key], []).get(one[key])).push(one); return all; };
  const projects = [...by('project')].filter(([name]) => name).sort((a, b) => a[1][0].t - b[1][0].t);
  add('Projects, in the order in which they began', (projects.length > 45 ? projects.filter(([, all]) => all.length > 2).slice(0, 60) : projects).map(([name, all], i, list) => {
    const [first, last] = [all[0], all.at(-1)], days = new Set(all.map((one) => day_number(one.t))).size; let quiet = [0, 0, 0]; for (let k = 1; k < all.length; k++) if (all[k].t - all[k - 1].t > quiet[0]) quiet = [all[k].t - all[k - 1].t, all[k - 1], all[k]];
    const before = list[i - 1]?.[1][0], near = before && first.t - before.t < 2 * DAY ? ` It began ${gap(before.t, first.t)} after ${list[i - 1][0]}.` : '';
    return `${name}: ${unit(all.length, 'message')} on ${unit(days, 'day')}, ${first.id} ${stamp(first.t)} to ${last.id} ${stamp(last.t)}.${near}${quiet[0] > 14 * DAY ? ` Quiet for ${gap(quiet[1].t, quiet[2].t)} between ${quiet[1].id} and ${quiet[2].id}.` : ''} ${work.commits.has(name) && !changes.some((one) => one.name === name) ? ` We saved our work there at least ${unit(work.commits.get(name).n, 'time')} (git commit).` : ''} First words: ${cut(first.text, 160)}`;
  }));
  const told = [...changes].sort((a, b) => b.list.length - a.list.length).slice(0, 30 * room).sort((a, b) => a.list[0].t - b.list[0].t), each = Math.max(4, Math.min(24, Math.floor(200 * room / Math.max(1, told.length))));
  add('The code history: the saved changes (git commits) of the User in each project, most of them made by us. The titles are our notes, not words of the User', told.map((one) => history_of(one, each, cut)));
  const talk = new Map(); for (const one of moments) for (const word of words_in(one.text)) if (word.length > 3 && !is_usual(word) && !COMMON.has(word)) (talk.get(word) ?? talk.set(word, []).get(word)).push(one);
  const least = moments.length > 400 ? 4 : moments.length > 80 ? 3 : 2;
  add('Words that the User came back to (messages, days, first and last)', [...talk].map(([word, all]) => ({ word, all, days: new Set(all.map((one) => day_number(one.t))).size })).filter(({ all, days }) => all.length >= least && days >= Math.min(2, least - 1)).sort((a, b) => b.days - a.days || b.all.length - a.all.length).slice(0, 70 * room)
    .map(({ word, all, days }) => `${word}: ${all.length} on ${unit(days, 'day')}, ${all[0].id} ${stamp(all[0].t)} to ${all.at(-1).id} ${stamp(all.at(-1).t)}`));
  const long = [...by('chat').values()].filter((all) => all.length > 5).sort((a, b) => b.length - a.length).slice(0, 10 * room);
  add('The chats with the most messages', long.map((all) => `${all[0].id} to ${all.at(-1).id}: ${unit(all.length, 'message')} in ${gap(all[0].t, all.at(-1).t)}. It began: ${cut(all[0].text, 110)} / It ended: ${cut(all.at(-1).text, 110)}`));
  const again = new Map(); for (const one of moments) { const key = bare(one.text); if (key.split(' ').length > 2 && key.length < 120) (again.get(key) ?? again.set(key, []).get(key)).push(one); }
  add('Typed more than once, word for word', [...again.values()].filter((all) => all.length > 1).sort((a, b) => b.length - a.length).slice(0, 12).map((all) => `${all.length} times, ${all[0].id} ${stamp(all[0].t)} to ${all.at(-1).id} ${stamp(all.at(-1).t)}: ${cut(all[0].text, 100)}`));
  const files = [...work.files].map(([path, one]) => ({ name: path.split(/[\\/]/).slice(-2).join('/'), ...one, days: one.days.size ?? one.days })).filter((one) => one.n > 3).sort((a, b) => b.days - a.days || b.n - a.n).slice(0, 12);
  add('Files that we wrote again and again', files.map((one) => `${one.name}: ${unit(one.n, 'time')} on ${unit(one.days, 'day')}, ${stamp(one.first)} to ${stamp(one.last)}`));
  const marks = []; const known = new Set(); for (const one of work.marks) { const key = `${one.project} ${one.text.split(/\s+/).slice(0, 2).join(' ')}`; if (!known.has(key) || /tag|submit|release|altool/.test(one.text)) { known.add(key); marks.push(`${stamp(one.t)} [${one.project || 'home'}] ${cut(one.text, 70)}`); } }
  add('What our commands show', spread(marks, 40 * room));
  if (moments.reduce((sum, one) => sum + Math.min(one.text.length, 260) + 40, 0) < 75_000 * room) { add('Every message, in order', moments.map((one, i) => `${one.id} ${stamp(one.t)}${one.project === moments[i - 1]?.project ? '' : ` [${one.project || 'home'}]`} ${cut(one.text, 260)}`)); return parts.join('\n\n'); }
  const shown = new Set(); for (const [title, rule] of Object.entries(SIGNS)) { const found = moments.filter((one) => !shown.has(one.id) && rule.test(low(one.text)) && one.text.length > 8); const some = spread(found, 45 * room); for (const one of some) shown.add(one.id); add(`${title}${found.length > some.length ? ` (${some.length} of ${found.length})` : ''}`, some.map((one) => show(one))); }
  const openers = [...by('chat').values()].map((all) => all.find((one) => one.text.length > 15) ?? all[0]).filter((one) => !shown.has(one.id)).sort((a, b) => a.t - b.t), some = spread(openers, 160 * room);
  add(`How chats began, through the year${openers.length > some.length ? ` (${some.length} of ${openers.length})` : ''}`, some.map((one) => show(one, 110)));
  return parts.join('\n\n');
}
const TURNS = /\b(?:initial|first|scaffold|re-?nam\w*|launch\w*|releas\w*|version|v\d+|live|publish\w*|submit\w*|app store|production|deploy\w*|domain|revert\w*|remove\w*|delete\w*|drop\w*|replac\w*|rewrite|rebuild|start\w*|again|bring back|restore\w*|goodbye|final\w*|new name|logo|icon)\b/i;
/** One project in the code history: its first day, its loudest day, its longest silence, its versions, and the titles that can hold a story. */
function history_of({ name, older, tags, list }, most, cut) {
  const days = new Map(), weeks = new Map(); let quiet = [0]; list.forEach((one, i) => { for (const [map, key] of [[days, day_number(one.t)], [weeks, Math.floor((day_number(one.t) + 3) / 7)]]) (map.get(key) ?? map.set(key, []).get(key)).push(one); if (i && one.t - list[i - 1].t > quiet[0]) quiet = [one.t - list[i - 1].t, list[i - 1], one]; });
  const [top, week] = [days, weeks].map((map) => [...map.values()].sort((a, b) => b.length - a.length)[0]), first = list[0], last = list.at(-1), with_title = list.filter((one) => one.title), turns = spread(with_title.filter((one) => TURNS.test(one.title)), Math.ceil(most * .6)), rest = spread(with_title, most - turns.length), marks = new Map([first, last, ...turns, ...rest].map((one) => [one.id, one]));
  return `${name}: ${unit(list.length, 'saved change')} on ${unit(days.size, 'day')}, ${first.id} ${stamp(first.t)} to ${last.id} ${stamp(last.t)}. ${older ? 'It began before this year.' : `${first.id} is the first one.`} Most on one day: ${top.length} on ${date_of(top[0].t)} (${top[0].id} to ${top.at(-1).id}).${weeks.size > 3 ? ` Most in one week: ${week.length} (${week[0].id} to ${week.at(-1).id}).` : ''}${quiet[0] > 14 * DAY ? ` Silent for ${gap(quiet[1].t, quiet[2].t)} between ${quiet[1].id} and ${quiet[2].id}.` : ''}${tags.length ? ` Versions: ${spread(tags, 8).map(({ tag, t }) => `${tag} on ${date_of(t)}`).join(', ')}.` : ''}\n${[...marks.values()].sort((a, b) => a.t - b.t).map((one) => `   ${one.id} ${stamp(one.t)} ${cut(one.title || 'a saved change', 90)}`).join('\n')}`;
}
/** Words that say nothing about a subject. words.mjs has the words of any work. */
const COMMON = new Set(`also actually another anything around because before being better bigger button came cannot care come coming could couldn't didn't does doesn't doing don't each easy either else ever every everything exactly fine from going gone gonna good great hello here hers highlight honestly into it's just keep kind last later least less like little look looks maybe mean might more most much nice okay only other over page please pretty probably quick quite rather really right same seems sentence short should shouldn't simple since smaller some someone something sometimes sorry still stuff sure than thank thanks that that's their them then there there's these they thing things think this those though through together tomorrow totally under very wait want wasn't well were what what's when where which while will with without won't work works would wouldn't yeah your you're you've morning today tonight anyway across bottom bring check done every find give gets give guess have having haven't hasn't help idea instead isn't just know left lets let's line lines long looking made makes making mine much myself need needs never next nope nothing once ones onto open part perhaps plus point put ready said says second send sent show shows side start stop take tell text there they'd they'll they're time tiny took try trying turn until used using usually we'll we're we've whole why works write written wrong yes yesterday called wrote went thats asked starting count true table monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december tues thurs folder whats`.split(' ').flatMap((word) => [word, word.replace(/'/g, '')]));

/** What the User wrote about a word, or what stands around one message. */
export function look({ moments, changes = [] }, asked) {
  if (/^[mg]\d+(?:[\s,|]+[mg]\d+)+$/.test(asked.trim())) { const all = asked.trim().split(/[\s,|]+/).slice(0, 12).flatMap((one) => look({ moments, changes }, one).split(/\n(?! )/)); return [...new Set(all)].join('\n'); } // The same chat shows once.
  const saved = (one, name) => `${one.id} ${stamp(one.t)} [saved change in ${name}] ${one.title || 'its title is left out'}`, mark = /^g\d+$/.exec(asked)?.[0];
  if (mark) { for (const { name, list } of changes) { const at = list.findIndex((one) => one.id === mark); if (at >= 0) { const { t } = list[at], near = moments.filter((one) => Math.abs(one.t - t) < 6 * 3600_000).slice(-60); return `${list.slice(Math.max(0, at - 8), at + 16).map((one) => saved(one, name)).join('\n')}\n\nWhat the User wrote within six hours of ${mark}:\n${near.map((one) => `${one.id} ${stamp(one.t)} [${one.project || 'home'}] ${cut(one.text, 200)}`).join('\n') || 'nothing'}`; } } return `There is no saved change ${mark}.`; }
  const id = /^m\d+$/.exec(asked)?.[0], full = (one) => `${one.id} ${stamp(one.t)} [${one.project || 'home'}, ${one.chat}] ${cut(one.text, 700)}\n    ${one.answer ? `we answered: ${one.answer}` : 'our answer is not in the records, or it is left out'}`;
  if (id) { const at = moments.findIndex((one) => one.id === id); if (at < 0) return `There is no message ${id}.`; const { chat } = moments[at]; const same = moments.filter((one) => one.chat === chat), k = same.findIndex((one) => one.id === id); return same.slice(Math.max(0, k - 6), k + 12).map(full).join('\n'); }
  const day = /^(?:(\d{1,2}) )?(january|february|march|april|may|june|july|august|september|october|november|december)$/i.exec(asked.trim());
  if (day) { const found = moments.filter((one) => month_of(one.t).toLowerCase() === day[2].toLowerCase() && (!day[1] || new Date(one.t).getDate() === Number(day[1]))), some = spread(found, 260); return `${unit(found.length, 'message')}${some.length < found.length ? `, and here are ${some.length} of them` : ''}.\n${some.map((one) => `${one.id} ${stamp(one.t)} [${one.project || 'home'}] ${cut(one.text, day[1] ? 300 : 130)}`).join('\n')}`; }
  const words = low(asked).split(/\s*\|\s*/).filter(Boolean), found = moments.filter((one) => words.some((word) => has(one.text, word))); const notes = changes.flatMap(({ name, list }) => list.filter((one) => one.title && words.some((word) => has(one.title, word))).map((one) => ({ one, name }))), in_code = notes.length ? `\nAlso in the titles of ${unit(notes.length, 'saved change')}:\n${spread(notes, 25).map(({ one, name }) => saved(one, name)).join('\n')}` : ''; if (!found.length) return `The User never wrote “${asked}”.${in_code}`;
  const some = spread(found, 40); return `${unit(found.length, 'message')} on ${unit(new Set(found.map((one) => day_number(one.t))).size, 'day')}, first ${date_of(found[0].t)}, last ${date_of(found.at(-1).t)}.${some.length < found.length ? ` Here are ${some.length} of them.` : ''}\n${some.map((one) => `${one.id} ${stamp(one.t)} [${one.project || 'home'}, ${one.chat}] ${cut(one.text, 260)}`).join('\n')}${in_code}`;
}
/** A whole word, also with an ending: “sleeper” finds “sleepers”. */
const has = (text, word) => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:s|es|'s)?(?![\\p{L}\\p{N}])`, 'u').test(low(text));

// ---------- The numbers of a story ----------

/** The time between two moments, in the unit in which a person would say it. */
export function gap(from, to) {
  const minutes = Math.round(Math.abs(to - from) / 60_000), hours = Math.floor(minutes / 60), days = Math.abs(day_number(to) - day_number(from));
  if (minutes < 1) return unit(Math.max(1, Math.round(Math.abs(to - from) / 1000)), 'second');
  if (minutes < 60) return unit(minutes, 'minute'); if (minutes < 36 * 60) return `${unit(hours, 'hour')}${minutes % 60 && hours < 12 ? ` and ${unit(minutes % 60, 'minute')}` : ''}`;
  return unit(days, 'day');
}
/** One value of a story. Every way to make one names the messages that prove it. Returns { text, n, proof } or a fault as a text. */
export function value_of(rule, facts) {
  const { moments, changes = [] } = facts;
  if (!rule || typeof rule !== 'object') return 'is not a rule.';
  const at = (id) => find(facts, id), missing = (ids) => ids.filter((id) => !at(id));
  if (typeof rule.day === 'string') return at(rule.day) ? { text: date_of(at(rule.day).t), proof: [rule.day] } : `names a message that does not exist: ${rule.day}`;
  if (typeof rule.month === 'string') return at(rule.month) ? { text: month_of(at(rule.month).t), proof: [rule.month] } : `names a message that does not exist: ${rule.month}`;
  if (Array.isArray(rule.gap)) { const [a, b] = rule.gap; if (rule.gap.length !== 2 || missing([a, b]).length) return `needs two messages that exist: ${rule.gap}`; if (at(b).t <= at(a).t) return 'ends before it starts.'; return { text: gap(at(a).t, at(b).t), n: Math.abs(day_number(at(b).t) - day_number(at(a).t)), hours: (at(b).t - at(a).t) / 3_600_000, proof: [a, b] }; }
  if (Array.isArray(rule.these)) { const ids = [...new Set(rule.these)]; if (missing(ids).length) return `names messages that do not exist: ${missing(ids)}`; const n = ids.length; return { text: rule.count === 'times' ? (n === 1 ? 'once' : n === 2 ? 'twice' : `${count(n)} times`) : count(n), n, proof: ids }; }
  if (typeof rule.number === 'string') {
    // A number that stands in a message or in an answer, such as “3 versions”. Money stays out of the page.
    const one = at(rule.from), typed = rule.number.trim(); if (!one) return `names a message that does not exist: ${rule.from}`; if (!/^\d[\d.,]{0,8}[%k]?$/i.test(typed)) return `is not a number that a page can show: ${typed}`;
    const there = (text = '') => new RegExp(`(?<![\\d.,$€£])${typed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d|[.,]\\d|\\s?(?:[€$£]|eur|usd|gbp|dollar|euro|pound|quid))`, 'i').test(text); if (!there(one.text) && !there(one.answer)) return `is not in ${rule.from}, and not in our answer to it, or it is money: ${typed}`;
    const vague = [one.text, one.answer].some((text) => new RegExp(`\\b(?:about|around|roughly|nearly|almost|some|circa|ca\\.?|maybe|or so) ${typed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)|(?<!\\d)${typed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:ish|ish\\b| or so)`, 'i').test(text ?? ''));
    const n = Number(typed.replace(/,/g, '').replace(/[%k]/i, '')); return { text: vague ? `about ${typed}` : typed, ...(Number.isInteger(n) && n > 0 && { n }), proof: [rule.from] };
  }
  if (typeof rule.quote === 'string') {
    const one = at(rule.from); if (!one) return `quotes a message that does not exist: ${rule.from}`; if (one.change) return `is a quote of ${rule.from}, but the User did not write that. It is our note. Use {"note": …} only if the note is the joke.`; const plain = (text) => low(one_line(text)).replace(/[“”"]/g, ''), words = plain(rule.quote).replace(/[.,;:!?…]+$/, '');
    const start = plain(one.text).indexOf(words); if (!words || start < 0 || /[\p{L}\p{N}]/u.test(plain(one.text)[start - 1] ?? ' ') || /[\p{L}\p{N}]/u.test(plain(one.text)[start + words.length] ?? ' ')) return `quotes words that are not in ${rule.from}: “${rule.quote}”`;
    return { text: `“${one_line(rule.quote).replace(/[“”"]/g, '')}”`, quote: rule.quote, proof: [rule.from] };
  }
  if (typeof rule.note === 'string') {
    const one = at(rule.from); if (!one?.change) return `needs a saved change that exists: ${rule.from}`; const text = one_line(rule.note).replace(/[“”"]/g, ''); if (!text || !low(one.text).includes(low(text))) return `holds words that are not in ${rule.from}: “${rule.note}”`;
    return { text: `“${text}”`, quote: text, proof: [rule.from] };
  }
  if (typeof rule.changes === 'string') {
    const one = changes.find(({ name }) => name === rule.changes); if (!one) return `names a project without a code history: ${rule.changes}`;
    const since = rule.since ? at(rule.since)?.t : -Infinity, until = rule.until ? at(rule.until)?.t : Infinity, on = rule.on ? at(rule.on)?.t : 0; if (since === undefined || until === undefined || on === undefined) return 'names a message or a saved change that does not exist.';
    const found = one.list.filter(({ t }) => t >= since && t <= until && (!on || day_number(t) === day_number(on))); if (!found.length) return 'finds no saved change.';
    if (rule.count === 'pace') { const span = rule.on ? DAY : found.at(-1).t - found[0].t, each = span / Math.max(1, found.length - (rule.on ? 0 : 1)); return each > 0 ? { text: `one every ${gap(0, each)}`.replace('every 1 ', 'every '), proof: [found[0].id, found.at(-1).id] } : 'needs more than one saved change.'; }
    const n = rule.count === 'days' ? new Set(found.map(({ t }) => day_number(t))).size : found.length; return { text: unit(n, rule.count === 'days' ? 'day' : 'change'), n, proof: [found[0].id, found.at(-1).id] };
  }
  if (rule.word || rule.project) {
    const words = [rule.word ?? []].flat().map(low), since = rule.since ? at(rule.since)?.t : -Infinity, until = rule.until ? at(rule.until)?.t : Infinity; if (since === undefined || until === undefined) return 'names a message that does not exist.';
    const found = moments.filter((one) => one.t >= since && one.t <= until && (!rule.project || one.project === rule.project) && (!words.length || words.some((word) => has(one.text, word)))); if (!found.length) return 'finds no message.';
    const n = { messages: found.length, days: new Set(found.map((one) => day_number(one.t))).size, chats: new Set(found.map((one) => one.chat)).size }[rule.count ?? 'messages']; if (!n) return 'can count messages, days or chats.';
    return { text: unit(n, (rule.count ?? 'messages').slice(0, -1)), n, proof: found.slice(0, 3).map((one) => one.id) };
  }
  return 'is not a rule that this package knows.';
}
/** Says why a quote cannot stand on a page. Empty if it can. */
export function quote_fault(text, allowed) {
  if (text.length > 100) return 'is longer than 100 characters'; if (!is_open(text)) return 'can be private'; if (/\d{5}|\S@\S|\/\w+\/|[{}<>\\]/.test(text)) return 'has a code or an address';
  const strange = (text.match(/(?<=[\p{L}\p{N},;'’] )\p{Lu}[\p{L}'’]+/gu) ?? []).filter((word) => !/^I(?:['’]\w+)?$/.test(word) && !(word === word.toUpperCase() && word.length > 1 && (word.length > 5 || is_usual(low(word)) || COMMON.has(low(word)) || LOUD.has(low(word)))) && !KNOWN.has(low(word)) && !allowed.some((name) => low(name).split(/\s+/).includes(low(word)))); const person = low(text).split(/[^\p{L}]+/u).find((word) => PEOPLE.has(word)); return person ? `holds the name of a person, ${person}. Take the words beside it` : strange.length ? `holds a name: ${strange.join(', ')}` : '';
}
/** Words that people write in capitals when they mean it. */
const LOUD = new Set('knew know why how who empty all none more less now stop wait please help real same every ages love hate wow omg lol wtf again already ever not cannot must told said please working broken wrong right huge tiny three twice'.split(' '));
export const KNOWN = new Set('january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday christmas easter halloween new year app store google play github claude codex chatgpt python javascript typescript react swift excel word pdf css html api ui ios android mac windows linux postgres sqlite docker english french german spanish italian ai ok gb mb kb tb usb wifi tv dvd cd gps sms url faq qr'.split(' '));

/** People. This net has holes: the guide asks for no names at all, and each strange word with a capital must stand in "names". */
export const PEOPLE = new Set('adam alex alice amy andrea andrew anna anne anthony ben beth brian carl carla carol caroline charlie charlotte chris claire clara daniel dave david diana elena elizabeth ellie emily emma eric ethan eva fatima fiona frank fred george hannah harriet harry helen henry ian igor ingrid isabel jack james jan jane janet jason jean jen jenny jess jim joan joe john jon jonas josh juan judy julia julie karen kate katie kevin laura lauren leah lena leo liam linda lisa louise lucas lucy luke maria marie marion mario marcus margaret martha martin mary matt max megan michael mike mia miguel mohammed monica natalie nick nina noah nora olga oliver omar oscar paul paula pedro pete peter petra philip priya rachel raj rebecca richard rob robert rosa ruth sally sam samuel sandra sara sarah simon sofia sophie stefan steve susan tanya theo thomas tim tina tobias tom tomas tony vera victor wendy yusuf zoe'.split(' '));
