import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort } from 'node:worker_threads';
import { getConnectorAssetDirectory } from '@oomol-lab/open-connector';
import { IMESSAGE, PERSONAL_WHATSAPP } from '../../shared/message_replies.ts';
import { mac_tools } from '../imessage/index.ts';
import { message_tools } from '../messages/tools.ts';
import { service_catalog } from '../catalog/index.ts';
import { service_is_shown } from '../catalog/shown.ts';
import { check_tools } from '../connector/checks.ts';
import { circleback } from '../connector/circleback.ts';
import { google_contacts } from '../connector/google_contacts.ts';
import { tool_effect } from '../connector/tool_effect.ts';
import type { Match, Query, ServiceMatch } from './index.ts';

interface Provider {
  service: string;
  actions: readonly {
    name: string;
    description: string;
    operationType: string;
    inputSchema?: Record<string, unknown>;
  }[];
  triggers?: Parameters<typeof check_tools>[0];
}
const folder = join(getConnectorAssetDirectory(), 'catalog');
const { services, categories, suggested, groups } = service_catalog();
const meta = new Map(services.map((service) => [service.service, service]));
const known = [...new Set([...suggested, ...groups.flatMap((group) => group.first)])];
const custom: Provider[] = [circleback.definition, google_contacts.definition].map(
  ({ service, actions }) => ({
    service,
    actions,
  }),
);
// Zernio gives the connector its tools only after sign-in.
custom.push({ service: 'zernio', actions: [] });
for (const [service, list] of [
  [PERSONAL_WHATSAPP, message_tools],
  [IMESSAGE, mac_tools],
] as const) {
  custom.push({
    service,
    actions: list.map(({ tool, description, effect, input_schema }) => ({
      name: tool,
      description,
      operationType: effect === 'change' ? 'write' : effect,
      inputSchema: input_schema,
    })),
  });
}
function tools(provider: Provider, only: string | null = null): Match[] {
  const actions = provider.actions
    .filter((a) => !only || a.name === only)
    .map((a) => ({
      tool: a.name,
      description: a.description,
      effect: tool_effect(provider.service, a.name, a.operationType, false),
      ...(only ? { input_schema: a.inputSchema } : {}),
    }));
  return [
    ...actions,
    ...check_tools(provider.triggers ?? [])
      .filter((t) => !only || t.tool === only)
      .map(({ input_schema, ...tool }) => (only ? { ...tool, input_schema } : tool)),
  ];
}
const stop = new Set(
  'a an the our their to on in of i my for me is are was have has we at it can do what who which how much many when where did does please with and this that up out all from into if about any there some by us as new latest recent today yesterday tomorrow week last next month just getmy'.split(
    ' ',
  ),
);
const tokens = (x: string) =>
  (
    x
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .toLowerCase()
      .match(/[a-z0-9]+/g) || []
  )
    .map((t) => t.replace(/ies$/, 'y').replace(/(?<!s)s$/, ''))
    .filter((t) => !stop.has(t));

interface Document {
  service: string;
  name: string[];
  action: Match;
  description: string[];
  service_words: string[];
}
const index = new Map<string, Map<number, number>>(),
  docs: Document[] = [];
const counts = new Map<string, number>();
const names = services
  .flatMap(({ service, name, aliases }) =>
    [name, service, ...aliases].map((value) => ({ service, value: value.toLowerCase() })),
  )
  .sort((a, b) => b.value.length - a.value.length);
function build() {
  const data: { providers: { provider: Provider }[] } = JSON.parse(
    readFileSync(join(folder, 'apps-index.json'), 'utf8'),
  );
  for (const provider of [...data.providers.map((entry) => entry.provider), ...custom]) {
    const service = provider.service,
      m = meta.get(service);
    if (!m) continue;
    // A service ID keeps a name like WhatsApp together when its capitals split it into words.
    const service_words = tokens(service + ' ' + m.name);
    const available = tools(provider);
    counts.set(service, available.length);
    for (const action of available) {
      const id = docs.length;
      docs.push({
        service,
        name: tokens(action.tool),
        action,
        description: tokens(action.description),
        service_words,
      });
      for (const [weight, field] of [
        [1, action.tool],
        [0.56, action.description],
        [0.43, [service, m.name, ...m.aliases].join(' ')],
        [0.18, m.categories.map((i) => categories[i]).join(' ')],
      ] as const) {
        for (const term of new Set(tokens(field))) {
          const list = index.get(term) ?? new Map<number, number>();
          if (!list.has(id)) list.set(id, weight);
          index.set(term, list);
        }
      }
    }
  }
}
build();
// Each line gives everyday terms, related services and the words in their action names.
const domains = `
calendar agenda appointment schedule diary availability busy free|googlecalendar outlook_calendar|event
meeting conference call video webinar|zoom googlemeet googlecalendar microsoft_teams|meeting event
email mail inbox unread attachment draft|gmail outlook resend|email message
chat channel teammate team conversation coworker|slack microsoft_teams discord|message
sms text phone|twilio vonage|message
file folder drive storage pdf upload download|googledrive dropbox onedrive|file
spreadsheet sheet row cell column|googlesheets excel airtable|spreadsheet row
document doc note wiki page|googledocs notion|document page
invoice bill billing|quickbooks xero stripe paypal shopify|invoice
payment refund charge transaction balance|stripe paypal square quickbooks|payment capture
traffic visitor analytics pageview website session|google_analytics plausible_analytics posthog mixpanel|report traffic
ticket support helpdesk complaint|zendesk freshdesk intercom|ticket
package parcel shipment delivery tracking|17track aftership shippo|tracking
lead prospect crm deal contact pipeline customer|hubspot salesforce pipedrive|lead contact
blog article|wordpress ghost hashnode|post
repo repository pull commit branch code|github gitlab bitbucket|repository
issue bug error crash exception outage|linear jira github sentry|issue
task todo reminder deadline overdue due|asana todoist clickup trello|task
signature contract signing sign|pandadoc dropbox_sign boldsign esignatures_io|signature signing document
translation translate language|deepl microsoft_text_translate|translate text
weather forecast temperature rain|weatherapi weatherbit openweather|weather
order product inventory store stock shipping|shopify woocommerce|order product
newsletter subscriber campaign mailing audience unsubscribe|mailchimp convertkit|subscriber campaign
social tweet|twitter linkedin facebook instagram|post
survey form response|typeform googleforms|response
song music playlist|spotify|track
map direction route address|google_maps mapbox|location
`
  .trim()
  .split('\n')
  .map((r) => r.split('|').map((v) => v.split(' ')));
const verbs = [
  ['find search locate lookup look matching', 'search find list lookup'],
  ['send share notify tell publish post email message text ping', 'send post publish'],
  [
    'add make open create start log raise file schedule book set arrange invite put write record save append',
    'create add append insert schedule',
  ],
  ['change edit move update rename mark assign', 'update edit move patch'],
  ['remove delete cancel close stop', 'delete remove cancel close'],
  [
    'list show read see check view fetch give count look retrieve get display summarize review browse',
    'list search get fetch read',
  ],
  ['upload', 'upload create'],
  ['download', 'download export'],
  ['refund', 'refund'],
  ['reply respond', 'reply respond'],
  ['draft', 'draft'],
  ['track', 'track tracking get'],
  ['translate', 'translate'],
].map((v) => v.map((t) => t.split(' ')));

function rank(q: string, request: Query): ServiceMatch[] {
  const phrase = q.toLowerCase();
  const terms = tokens(q),
    scores = new Float32Array(docs.length),
    ids = new Set<number>(),
    hints = new Map<string, number>(),
    bonus = new Map<string, number>();
  const add = (t: string, v: number) => hints.set(t, Math.max(v, hints.get(t) || 0));
  terms.forEach((t) => add(t, 1));
  const domain = new Set<string>();
  for (const [keys, sv, words] of domains)
    if (keys.some((k) => terms.includes(k))) {
      sv.forEach((s, i) => bonus.set(s, Math.max(bonus.get(s) || 0, 6.6 - i * 0.42)));
      words.forEach((t) => {
        add(t, 0.68);
        domain.add(t);
      });
    }
  let op = terms.map((t) => verbs.find(([a]) => a.includes(t))?.[1]).find(Boolean);
  if (terms[0] === 'file' && terms.length === 1) op = undefined;
  if (!op && /^(what|who|how|when|which|where|are|do|is|any)\b/i.test(q))
    op = ['list', 'fetch', 'search', 'get'];
  if (terms.includes('traffic') || terms.includes('analytics')) op = ['run', 'get', 'query'];
  if (terms.includes('pull') && terms.includes('request') && !terms.includes('create'))
    op = ['list', 'get', 'search'];
  if (terms.includes('email') && terms.includes('draft')) op = ['draft', 'create'];
  if (terms.includes('meeting') && terms.includes('schedule') && terms[0] === 'schedule')
    bonus.delete('googlecalendar');
  const objects = new Set([...terms.filter((t) => !verbs.some(([v]) => v.includes(t))), ...domain]);
  if (op) op.forEach((t) => add(t, 0.28));
  for (const [t, v] of hints) {
    const list = index.get(t);
    if (!list) continue;
    const idf = Math.min(6, Math.log(1 + docs.length / list.size));
    for (const [i, w] of list) {
      scores[i] += idf * v * w;
      ids.add(i);
    }
  }
  const matches: { service: string; action: Match; score: number }[] = [];
  for (const i of ids) {
    const { service: s, name, action, description: desc, service_words: serv } = docs[i];
    if (request.service && s !== request.service) continue;
    let score = scores[i];

    if (op) {
      const pos = op.indexOf(name[0]);
      score += pos >= 0 ? 4 - pos * 0.36 : op.some((t) => name.includes(t)) ? 1.5 : -1.6;
    }
    const noun = name.some((t) => objects.has(t));
    if (
      objects.size &&
      !noun &&
      !desc.some((t) => objects.has(t)) &&
      !serv.some((t) => terms.includes(t))
    )
      continue;
    if (noun) score += 3;
    if (domain.size && name.some((t) => domain.has(t))) score += 2.4;
    if (noun || !domain.size) score += bonus.get(s) || 0;
    if (
      op &&
      !op.includes(name[0]) &&
      ['delete', 'remove', 'cancel', 'destroy', 'revoke'].includes(name[0])
    )
      continue;
    if (op && op.includes('send') && name[0] === 'create' && name.includes('post')) score += 4;
    if (op && op.includes('send') && ['get', 'list', 'update', 'search'].includes(name[0]))
      score -= 5;
    if (terms.includes('traffic') && name.includes('acquisition')) score += 4;
    if (op?.[0] === 'refund' && !name.includes('refund')) continue;
    if (
      op &&
      op.includes('search') &&
      name.some((t) => ['update', 'delete', 'create', 'send', 'remove'].includes(t))
    )
      score -= 6;
    if (phrase.includes(meta.get(s)!.name.toLowerCase()) && meta.get(s)!.name.length > 3)
      score += 8;
    score -= 0.19 * name.length;
    if (known.includes(s)) score += 3.8 - 0.055 * known.indexOf(s);
    if (score > 0 && service_is_shown(s, request.connected))
      matches.push({ service: s, action, score });
  }
  const grouped = new Map<string, ServiceMatch>();
  const preferred = new Set<string>();
  const minimum = new Map<string, number>();
  const empty = (service: string): ServiceMatch => ({
    service,
    name: meta.get(service)!.name,
    tools: [],
    more: counts.get(service) ?? 0,
  });
  matches.sort((a, b) => b.score - a.score);
  // Keep the strongest matches for each service. Only comparable matches get an account boost.
  const threshold = (matches[0]?.score ?? 0) * 0.7;
  for (const { service, action, score } of matches) {
    if (score < (minimum.get(service) ?? 0)) continue;
    let group = grouped.get(service);
    if (!group) {
      group = empty(service);
      grouped.set(service, group);
      minimum.set(service, score * 0.7);
      if (score >= threshold && request.active.has(service)) preferred.add(service);
    }
    if (group.tools.length < 3) {
      group.tools.push(action);
      group.more--;
    }
  }
  const results = [...grouped.values()]
    .sort((a, b) => Number(preferred.has(b.service)) - Number(preferred.has(a.service)))
    .slice(0, 5);
  // A name like Monday reserves one place without filtering out other services.
  if (!request.service) {
    const named = new Set<string>();
    for (const { service, value } of names) {
      if (!value || !phrase.includes(value) || !service_is_shown(service, request.connected))
        continue;
      const pattern = new RegExp(
        '(?<![\\p{L}\\p{N}])' + value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}])',
        'u',
      );
      if (!pattern.test(phrase)) continue;
      named.add(service);
      if (named.size === 5) break;
    }
    for (const service of named) {
      if (results.some((hit) => hit.service === service)) continue;
      if (results.length === 5)
        results.splice(
          results.findLastIndex((hit) => !named.has(hit.service)),
          1,
        );
      results.push(grouped.get(service) ?? empty(service));
    }
  }
  return results.sort(
    (a, b) => Number(request.active.has(b.service)) - Number(request.active.has(a.service)),
  );
}
function preview({ service, tool, connected }: Query): ServiceMatch[] {
  if (!service || !meta.has(service) || !service_is_shown(service, connected)) return [];
  const provider =
    custom.find((p) => p.service === service) ??
    JSON.parse(readFileSync(join(folder, 'apps', service + '.json'), 'utf8'));
  return [{ service, name: meta.get(service)!.name, tools: tools(provider, tool), more: 0 }];
}
parentPort!.on('message', (request: Query) => {
  const results = request.query === null ? preview(request) : rank(request.query, request);
  parentPort!.postMessage({ id: request.id, results });
});
