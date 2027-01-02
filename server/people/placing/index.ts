import { same_form } from '../../shared/contact_addresses.ts';
import { other_addresses } from '../addresses/index.ts';

// Days are YYYY-MM-DD in the same local calendar as the message.
type Tie = {
  from: string;
  to: string;
  kind: 'works_at' | 'carries_messages' | 'other';
  start?: string;
  end?: string;
};
type Deal = { page: string; list: string; opened: string; ended?: string };
type Selection = { list: string; pages: readonly string[] };
type Context = {
  time_zone: string;
  own: readonly string[];
  pages: readonly { id: string; addresses: readonly string[] }[];
  ties: readonly Tie[];
  deals: readonly Deal[];
  // A list choice replaces automatic placement, including when the choice is neither.
  choices?: readonly Selection[];
  excluded?: readonly string[];
};

function active(tie: Tie, day: string, ties: readonly Tie[]) {
  if (tie.kind === 'other' || (tie.end && day > tie.end)) return false;
  if (tie.start) return day >= tie.start;
  if (tie.kind !== 'works_at') return true;
  // The previous job keeps its last day, even when the next start is unknown.
  return !ties.some(
    (previous) =>
      previous.kind === 'works_at' &&
      previous.from === tie.from &&
      previous.end &&
      (!tie.end || previous.end < tie.end) &&
      day <= previous.end,
  );
}

function candidates(deals: Deal[], day: string) {
  const open = deals.filter((deal) => !deal.ended || deal.ended >= day);
  if (open.length) return open;
  const last = deals.reduce((end, deal) => (deal.ended && deal.ended > end ? deal.ended : end), '');
  return deals.filter((deal) => deal.ended === last);
}

export function pages_for_message(
  message: { at: number; from: { address: string }; to: readonly { address: string }[] },
  context: Context,
) {
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: context.time_zone }).format(message.at);
  const { own, ties, deals } = context;
  const addresses = other_addresses(
    [message.from, ...message.to].map((contact) => contact.address),
    own,
  );
  const domains = new Set<string>();
  for (const key of addresses) {
    const at = key.indexOf('@');
    if (at >= 0) domains.add(key.slice(at));
  }
  const direct = new Set<string>();
  for (const page of context.pages) {
    if (
      page.addresses.some((value) => {
        if (value.startsWith('@')) return domains.has(value.toLowerCase());
        const form = same_form(value);
        return 'key' in form && addresses.has(form.key);
      })
    )
      direct.add(page.id);
  }

  const pages = new Set(direct);
  const chosen_lists = new Set(context.choices?.map((choice) => choice.list));
  for (const deal of deals) if (chosen_lists.has(deal.list)) pages.delete(deal.page);
  const linked = new Set<string>();
  for (const tie of ties) {
    if (direct.has(tie.from) && active(tie, day, ties)) linked.add(tie.to);
  }
  const deal_pages = new Set(deals.map((deal) => deal.page));
  for (const id of linked) if (!deal_pages.has(id)) pages.add(id);

  const tomorrow = new Date(day);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const latest_opening = tomorrow.toISOString().slice(0, 10);
  const eligible = deals.filter((deal) => linked.has(deal.page) && deal.opened <= latest_opening);
  const by_list = Map.groupBy(eligible, (deal) => deal.list);
  const excluded = new Set(context.excluded);
  const unclear: Selection[] = [];
  for (const choice of context.choices ?? []) {
    by_list.delete(choice.list);
    for (const id of choice.pages) pages.add(id);
  }
  for (const [list, group] of by_list) {
    const options = candidates(group, day)
      .map((deal) => deal.page)
      .filter((id) => !excluded.has(id));
    if (options.length === 1) pages.add(options[0]);
    if (options.length > 1) unclear.push({ list, pages: options });
  }
  for (const id of excluded) pages.delete(id);
  return { pages: [...pages], unclear };
}
