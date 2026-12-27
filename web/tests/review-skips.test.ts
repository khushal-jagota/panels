import { decisionIdentity } from '../src/lib/review/decision';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  limitSkips,
  parseSkips,
  skipKey,
  SKIP_LIMIT,
  stringifySkips,
  type SkipList,
} from '../src/lib/review/skips';
import {
  messageAnsweredLocally,
  projectWebReviewQueue,
  skipShownByQueue,
  type ReviewOutbox,
} from '../src/lib/review/queue';
import type { ReviewSkipEntry, ReviewSkipMarks } from '../../server/review_skips/contracts';
import type { ReviewQueueResponse } from '../../server/navigation/views/review_queue_contracts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock('../src/lib/mutate');
});

const emptyMarks = (overrides: Partial<ReviewSkipMarks> = {}): ReviewSkipMarks => ({
  proposal: null,
  messages: {},
  asks: {},
  ...overrides,
});

const skipEntry = (
  id: string,
  at = 1,
  marks: ReviewSkipMarks = emptyMarks(),
  kind: 'ticket' | 'conversation' = 'ticket',
): ReviewSkipEntry => ({ kind, id, marks, at, whole: true });

const emptyOutbox = (overrides: Partial<ReviewOutbox> = {}): ReviewOutbox => ({
  decisions: new Set(),
  reads: {},
  skips: {},
  ...overrides,
});

async function openTab(
  storage: Map<string, string>,
  options: { blocked?: boolean; server?: string; send?: (entries: ReviewSkipEntry[]) => Promise<unknown> } = {},
) {
  const handlers: Array<(event: StorageEvent) => void> = [];
  const blocked = () => {
    if (options.blocked) throw new Error('blocked');
  };
  vi.stubGlobal('window', {
    localStorage: {
      get length() {
        return storage.size;
      },
      key: (index: number) => [...storage.keys()][index] ?? null,
      getItem: (key: string) => {
        blocked();
        return storage.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        blocked();
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        blocked();
        storage.delete(key);
      },
    },
    addEventListener: (_type: string, handler: (event: StorageEvent) => void) =>
      handlers.push(handler),
    removeEventListener: () => {},
  });
  vi.resetModules();
  const sent: ReviewSkipEntry[][] = [];
  vi.doMock('../src/lib/mutate', () => ({
    mutateJson: async (_path: string, request: { body: { entries: ReviewSkipEntry[] }; keptInOutbox: boolean }) => {
      sent.push(request.body.entries);
      // Risk: without it, an update keeps a second copy and shows its raw data to the owner.
      expect(request.keptInOutbox).toBe(true);
      return { entries: await (options.send ?? (async (entries) => entries))(request.body.entries) };
    },
  }));
  const { connectionStatus } = await import('../src/lib/liveSocket');
  const { reviewSkips, skipCard } = await import('../src/lib/review/skipStore.svelte');
  connectionStatus.set('connected');
  reviewSkips.start();
  // The sidebar's feed names the server, on every page.
  if (options.server) reviewSkips.sendTo(options.server);
  const names = (list: SkipList) =>
    Object.values(list)
      .map((entry) => entry.id)
      .sort();
  return {
    store: reviewSkips,
    skip: skipCard,
    connect: (up: boolean) => connectionStatus.set(up ? 'connected' : 'unreachable'),
    sent,
    pendingIds: (scope: string) => names(reviewSkips.waiting(scope)),
    hear: (storageKey: string, newValue: string | null) =>
      handlers.forEach((handler) => handler({ key: storageKey, newValue } as StorageEvent)),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

const failure = async (status?: number, ours = false, detail?: unknown) =>
  new (await import('../src/lib/api')).PlannerFetchError('failed', ours ? 'validation' : 'http_error', {
    status,
    isPlannerError: ours,
    detail,
  });

describe('unsent review skip buffer', () => {
  it('keeps at most SKIP_LIMIT newest unsent skips', () => {
    const list: SkipList = {};
    for (let index = 0; index < SKIP_LIMIT + 3; index += 1) {
      const id = `t${index}`;
      list[skipKey({ kind: 'ticket', id })] = skipEntry(id, index);
    }
    const capped = limitSkips(list);
    expect(Object.keys(capped)).toHaveLength(SKIP_LIMIT);
    expect(capped[skipKey({ kind: 'ticket', id: 't0' })]).toBeUndefined();
    expect(capped[skipKey({ kind: 'ticket', id: `t${SKIP_LIMIT + 2}` })]).toBeDefined();
  });

  it('reads invalid stored text as empty and drops only malformed entries', () => {
    const valid: SkipList = { [skipKey({ kind: 'ticket', id: 't1' })]: skipEntry('t1', 1) };
    expect(Object.keys(parseSkips(stringifySkips(valid)))).toHaveLength(1);
    const oldShape =
      '{"version":1,"entries":{"[\\"ticket\\",\\"t1\\"]":{"fingerprint":"f","at":1}}}';
    for (const raw of [
      null,
      '',
      'garbage',
      '[]',
      '7',
      oldShape,
      '{"version":2,"entries":{}}',
      '{"version":1,"entries":[]}',
      '{"version":1}',
    ]) {
      expect(parseSkips(raw)).toEqual({});
    }
    const entry = '{"marks":{"proposal":null,"messages":{},"asks":{}},"at":1}';
    const mixed = `{"version":1,"entries":{"[\\"ticket\\",\\"a\\"]":${entry},"[\\"ticket\\",\\"b\\"]":{"marks":{"proposal":null,"messages":{"c":"x"},"asks":{}},"at":1},"nonsense":${entry}}}`;
    expect(Object.keys(parseSkips(mixed))).toEqual([JSON.stringify(['ticket', 'a'])]);
  });

  it('sends a skip to the server and removes it from unsent storage once accepted', async () => {
    const storage = new Map<string, string>();
    const tab = await openTab(storage);
    tab.skip('server-1', { kind: 'ticket', id: 'x', marks: emptyMarks() });
    expect(tab.pendingIds('server-1')).toEqual(['x']);
    expect(storage.size).toBeGreaterThan(0);
    await settle();
    expect(tab.sent.map((entries) => entries.map((entry) => entry.id))).toEqual([['x']]);
    expect(storage.size).toBe(0);
    expect(tab.pendingIds('server-1')).toEqual([]);
    // Keep an accepted skip in the mask until a queue read shows it, or the card counts as new in
    // between.
    expect(Object.keys(tab.store.unseen('server-1'))).toEqual([skipKey({ kind: 'ticket', id: 'x' })]);
    const accepted: number[] = [];
    tab.store.settle('server-1', (entry, acceptedAt) => {
      accepted.push(acceptedAt - entry.at);
      return false;
    });
    expect(accepted).toEqual([expect.any(Number)]);
    expect(accepted[0]).toBeGreaterThanOrEqual(0);
    expect(Object.keys(tab.store.unseen('server-1'))).toHaveLength(1);
    tab.store.settle('server-1', () => true);
    expect(tab.store.unseen('server-1')).toEqual({});
  });

  it('retries an offline skip until accepted and drops a server-refused skip', async () => {
    vi.useFakeTimers();
    try {
      let online = false;
      const storage = new Map<string, string>();
      const tab = await openTab(storage, {
        send: async (entries) => {
          if (!online)
            throw new (await import('../src/lib/api')).PlannerFetchError('offline', 'network');
          return entries;
        },
      });
      tab.skip('server-1', { kind: 'ticket', id: 'x', marks: emptyMarks() });
      // A Manager's message and ask are two cards of one entry; offline, the second skip must
      // merge with the first, or the message skip is lost.
      tab.skip('server-1', { kind: 'conversation', id: 'c', marks: emptyMarks({ messages: { c: 4 } }) });
      tab.skip('server-1', { kind: 'conversation', id: 'c', marks: emptyMarks({ asks: { c: 9 } }) });
      await vi.advanceTimersByTimeAsync(0);
      expect(storage.size).toBeGreaterThan(0);
      expect(tab.pendingIds('server-1').sort()).toEqual(['c', 'x']);
      online = true;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(tab.sent.at(-1)!.find((entry) => entry.id === 'c')!.marks).toEqual(
        emptyMarks({ messages: { c: 4 }, asks: { c: 9 } }),
      );
      expect(storage.size).toBe(0);
      expect(tab.pendingIds('server-1')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
    // A card has one request at a time. A skip that changes on its way goes again, with all its marks.
    const held = new Map<string, string>();
    const answers: Array<(accepted: boolean) => void> = [];
    const slow = await openTab(held, {
      server: 'server-1',
      send: (entries) =>
        new Promise((accept, drop) =>
          answers.push((accepted) => (accepted ? accept(entries) : drop(new Error('dropped')))),
        ),
    });
    slow.skip('server-1', { kind: 'conversation', id: 'c', marks: emptyMarks({ messages: { c: 4 } }) });
    slow.skip('server-1', { kind: 'conversation', id: 'c', marks: emptyMarks({ asks: { c: 9 } }) });
    expect(slow.sent).toHaveLength(1);
    answers[0]!(true);
    await settle();
    expect(slow.sent[1]?.[0]?.marks).toEqual(emptyMarks({ messages: { c: 4 }, asks: { c: 9 } }));
    expect(held.size).toBe(1);
    // The connection returns before the request of the old one ends. The next request does not wait.
    slow.connect(false);
    slow.connect(true);
    expect(slow.sent).toHaveLength(2);
    answers[1]!(false);
    await settle();
    expect(slow.sent).toHaveLength(3);
    answers[2]!(true);
    await settle();
    expect(held.size).toBe(0);
    expect(slow.sent).toHaveLength(3);

    // The server refuses a whole request and names the one skip that it cannot read. Only that one ends.
    const ids = ['x', 'bad', 'y'];
    const storage = new Map(
      ids.map((id) => {
        const key = skipKey({ kind: 'ticket', id });
        return [`panels:outbox:review-skips:server-1:${key}`, stringifySkips({ [key]: skipEntry(id, Date.now()) })];
      }),
    );
    const refused = await openTab(storage, {
      server: 'server-1',
      send: async (entries) => {
        const index = entries.findIndex((entry) => entry.id === 'bad');
        if (index >= 0) throw await failure(400, true, { index });
        return entries;
      },
    });
    await vi.waitFor(() => expect(storage.size).toBe(0));
    expect(refused.sent.map((entries) => entries.map((entry) => entry.id))).toEqual([ids, ['x', 'y']]);
    expect(refused.pendingIds('server-1')).toEqual([]);
    expect(Object.values(refused.store.unseen('server-1')).map((entry) => entry.id)).toEqual(['x', 'y']);
  });

  // Distinct risk: any failure but a refusal of one skip by our own server loses the skip, and the card comes back.
  it('keeps a skip after every other failure, and sends it again', async () => {
    vi.useFakeTimers();
    try {
      for (const [status, ours, wait] of [
        [500, false, 5_000], [408, false, 5_000], [429, false, 5_000],
        // No answer came, though the live connection is up.
        [undefined, false, 5_000],
        // A proxy answers these, or our server refuses the request and not the skip.
        [403, false, 5_000], [404, false, 5_000], [403, true, 5_000],
        // The sign-in ended. No timer runs, and the next connection sends it.
        [401, true, null],
      ] as const) {
        const label = `${status} ${ours}`;
        let failing = true;
        const storage = new Map<string, string>();
        const tab = await openTab(storage, {
          send: async (entries) => {
            if (failing) throw await failure(status, ours);
            return entries;
          },
        });
        tab.skip('server-1', { kind: 'ticket', id: 'x', marks: emptyMarks() });
        await vi.advanceTimersByTimeAsync(0);
        expect(tab.pendingIds('server-1'), label).toEqual(['x']);
        expect(storage.size, label).toBe(1);
        // The wait grows to 30 seconds. No number of failures ends a skip.
        await vi.advanceTimersByTimeAsync(5_000 + 10_000 + 20_000 + 5 * 30_000);
        expect(tab.sent, label).toHaveLength(wait === null ? 1 : 9);
        expect(tab.pendingIds('server-1'), label).toEqual(['x']);
        // A new connection sends at once, and its first wait is short again.
        tab.connect(false);
        tab.connect(true);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(tab.sent, label).toHaveLength(wait === null ? 2 : 11);
        // A new skip of another card does not wait for it.
        failing = false;
        tab.skip('server-1', { kind: 'ticket', id: 'y', marks: emptyMarks() });
        await vi.advanceTimersByTimeAsync(0);
        expect(tab.sent.at(-1)!.map((entry) => entry.id), label).toEqual(['y']);
        expect(tab.pendingIds('server-1'), label).toEqual(['x']);
        tab.connect(false);
        tab.connect(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(storage.size, label).toBe(0);
      }

      // A skip made while the retry is on the way still goes when that retry is refused.
      const answers = [() => failure(500), () => failure(400, true, { index: 0 })];
      const tab = await openTab(new Map(), {
        send: async (entries) => {
          const answer = answers.shift();
          if (answers.length === 0 && answer) tab.skip('server-1', { kind: 'ticket', id: 'y', marks: emptyMarks() });
          if (answer) throw await answer();
          return entries;
        },
      });
      tab.skip('server-1', { kind: 'ticket', id: 'x', marks: emptyMarks() });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(tab.sent.map((entries) => entries.map((entry) => entry.id))).toEqual([['x'], ['x'], ['y']]);
      expect(tab.pendingIds('server-1')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps offline skips across tabs and reloads, isolated by server', async () => {
    const offline = { send: () => new Promise<never>(() => {}) };
    const x = { kind: 'ticket', id: 'x', marks: emptyMarks({ messages: { cx: 5 } }) } as const;
    const y = { kind: 'ticket', id: 'y', marks: emptyMarks({ messages: { cy: 8 } }) } as const;
    for (const bothOpen of [false, true]) {
      const storage = new Map<string, string>();
      const a = await openTab(storage, offline);
      expect(a.pendingIds('server-1')).toEqual([]);
      if (!bothOpen) a.skip('server-1', x);
      const b = await openTab(storage, offline);
      expect(b.pendingIds('server-1')).toEqual(bothOpen ? [] : ['x']);
      if (bothOpen) a.skip('server-1', x);
      b.skip('server-1', y);

      if (!bothOpen) {
        for (const [key, value] of storage) a.hear(key, value);
        expect(a.pendingIds('server-1')).toEqual(['x', 'y']);
      }

      expect(Object.fromEntries([...storage].map(([name, saved]) => [name, JSON.parse(saved)]))).toEqual(
        Object.fromEntries([x, y].map((skip) => [
          `panels:outbox:review-skips:server-1:["ticket","${skip.id}"]`,
          { version: 1, entries: { [`["ticket","${skip.id}"]`]: { ...skip, at: expect.any(Number), whole: true } } },
        ])),
      );
      // Nobody opens Review after the reload.
      const reloaded = await openTab(storage, { server: 'server-1' });
      expect(reloaded.pendingIds('server-2')).toEqual([]);
      await settle();
      expect(reloaded.sent.flat()).toMatchObject([x, y]);
      expect(reloaded.pendingIds('server-1')).toEqual([]);
      expect(reloaded.store.unseen('server-1')).toMatchObject({ [skipKey(x)]: x, [skipKey(y)]: y });
      expect(storage.size).toBe(0);
    }

    const blockedTab = await openTab(new Map(), { ...offline, blocked: true });
    blockedTab.skip('server-1', x);
    expect(blockedTab.pendingIds('server-1')).toEqual(['x']);

    const old = Date.now() - 60 * 24 * 60 * 60 * 1000;
    const abandoned = stringifySkips({
      [skipKey({ kind: 'ticket', id: 'q' })]: skipEntry('q', old),
    });
    const recent = stringifySkips({
      [skipKey({ kind: 'ticket', id: 'r' })]: skipEntry('r', Date.now()),
    });
    const waiting = (server: string, id: string) => `panels:outbox:review-skips:${server}:["ticket","${id}"]`;
    const cleanupStorage = new Map([
      [waiting('server-old', 'q'), abandoned],
      [waiting('server-live', 'r'), recent],
    ]);
    const cleaner = await openTab(cleanupStorage);
    expect(cleaner.pendingIds('server-1')).toEqual([]);
    expect([...cleanupStorage.keys()]).toEqual([waiting('server-live', 'r')]);
    // An older send must not clear a skip that another tab advanced before the answer.
    expect(cleaner.pendingIds('server-live')).toEqual(['r']);
    let answer = () => {};
    const sender = await openTab(cleanupStorage, {
      server: 'server-live',
      send: (entries) => new Promise((resolve) => (answer = () => resolve(entries))),
    });
    await settle();
    const later = await openTab(cleanupStorage, offline);
    const updated = { ...x, id: 'r' };
    later.skip('server-live', updated);
    answer();
    await settle();
    const retry = await openTab(cleanupStorage, { server: 'server-live' });
    await settle();
    expect(sender.sent.flat().map((entry) => entry.id)).toEqual(['r']);
    expect(retry.sent.flat()).toMatchObject([updated]);
    await settle();
    expect(cleanupStorage.size).toBe(0);

    // Risk: older builds named the server by a name that ended with each start, so a restart stranded a
    // skip. Both older shapes are taken over. The press comes before the sidebar names the server.
    const restarted = new Map([
      ['panels:review-skips-unsent:started-1', recent],
      ['panels:review-skips-unsent:started-2:["ticket","x"]', stringifySkips({ [skipKey(x)]: skipEntry('x', 5, x.marks) })],
    ]);
    const upgraded = await openTab(restarted, offline);
    upgraded.skip('server-1', y);
    expect([...restarted.keys()].sort()).toEqual(['r', 'x', 'y'].map((id) => waiting('server-1', id)));
    const early = await openTab(restarted);
    early.skip('server-1', y);
    early.store.sendTo('server-1');
    await settle();
    expect(new Set(early.sent.flat().map((entry) => entry.id))).toEqual(new Set(['r', 'x', 'y']));
    expect(restarted.size).toBe(0);
  });
});

describe('projectWebReviewQueue', () => {
  // Risk: a local read/reply mask with a null server sequence previously treated `null` as
  // covered and hid newer unread messages until a reload.
  it('never hides a message with null latest_sequence behind a local read mask', () => {
    expect(messageAnsweredLocally({ conversation_id: 'c1', latest_sequence: null }, { c1: { through: 10 } })).toBe(
      false,
    );
    expect(messageAnsweredLocally({ conversation_id: 'c1', latest_sequence: 10 }, { c1: { through: 10 } })).toBe(
      true,
    );
    expect(messageAnsweredLocally({ conversation_id: 'c1', latest_sequence: 11 }, { c1: { through: 10 } })).toBe(
      false,
    );
  });

  // Risk: server-owned queue responses drive skipped flags, counts, and immediate drops when
  // another tab/device handles an item, while failing closed when unavailable.
  it('projects server skipped flags, drops handled entries immediately, respects unsent skips, and fails closed', () => {
    expect(projectWebReviewQueue(undefined, emptyOutbox())).toMatchObject({
      available: false,
      cards: [],
      summary: null,
    });
    const unavailable: ReviewQueueResponse = {
      available: false,
      installation_id: null,
      scope: null,
      entries: [],
      counts: null,
      claims: null,
    };
    expect(projectWebReviewQueue(unavailable, emptyOutbox())).toMatchObject({
      available: false,
      cards: [],
      summary: null,
    });

    const proposalIdentity = JSON.stringify(['t1', 'brief', 'brief', 100, 1]);
    const ticketMark = emptyMarks({
      proposal: { identity: proposalIdentity, order: [100, 1] },
      messages: { c1: 5 },
    });
    const messageMark = emptyMarks({ messages: { c2: 8 } });
    const response: Extract<ReviewQueueResponse, { available: true }> = {
      available: true,
      installation_id: 'started-1',
      scope: 'server-1',
      claims: null,
      entries: [
        {
          kind: 'ticket',
          id: 't1',
          title: 'Ticket 1',
          recap: '',
          stage: 'needs_brief',
          project_id: 'project_a',
          manager_id: null,
          waiting_since: 100,
          place: null,
          skipped: false,
          skip_mark: ticketMark,
          proposal: {
            ticket_id: 't1',
            field: 'brief',
            title: 'Ticket 1',
            waiting_since: 100,
            proposal_field: 'brief',
            proposal_id: 1,
            identity: proposalIdentity,
            skipped: false,
            skip_mark: emptyMarks({ proposal: { identity: proposalIdentity, order: [100, 1] } }),
          },
          messages: [
            {
              conversation_id: 'c1',
              address_id: 'addr-1',
              address_current: true,
              owner_kind: 'ticket',
              owner_id: 't1',
              title: 'Ticket 1',
              waiting_since: 110,
              latest_sequence: 5,
              owner_read_through_sequence: 0,
              recap: 'Recap',
              skipped: false,
              skip_mark: emptyMarks({ messages: { c1: 5 } }),
            },
          ],
          ask: null,
        },
        {
          kind: 'conversation',
          id: 'c2',
          address_id: 'addr-2',
          owner_kind: 'manager',
          owner_id: 'm1',
          project_id: 'project_b',
          title: 'Manager 1',
          waiting_since: 200,
          place: null,
          skipped: true,
          skip_mark: messageMark,
          message: {
            conversation_id: 'c2',
            address_id: 'addr-2',
            address_current: true,
            owner_kind: 'manager',
            owner_id: 'm1',
            title: 'Manager 1',
            waiting_since: 200,
            latest_sequence: 8,
            owner_read_through_sequence: 0,
            recap: '',
            skipped: true,
            skip_mark: messageMark,
          },
          ask: null,
        },
      ],
      counts: { new_entries: 1, skipped_entries: 1, new_cards: 2, skipped_cards: 1 },
    };

    const initial = projectWebReviewQueue(response, emptyOutbox());
    expect(initial.available).toBe(true);
    expect(initial.summary).toEqual({ new: 1, skipped: 1 });
    expect(initial.cards.map((card) => [card.key, card.skipped, card.manager_id])).toEqual([
      ['ticket:t1', false, null],
      ['message:c2', true, 'm1'],
    ]);
    const placed = { ...response, entries: [response.entries[0], { ...response.entries[1], place: 0 }] };
    expect(projectWebReviewQueue(placed, emptyOutbox()).cards.map((card) => card.key)).toEqual(['message:c2', 'ticket:t1']);
    // Risk: the claims of the night stand before a proposal, or the count leaves them out.
    const claims = { claims: 7, newest: 9, waiting_since: 1, skipped: false };
    const withClaims = projectWebReviewQueue({ ...placed, claims }, emptyOutbox());
    expect(withClaims.cards.map((card) => card.key)).toEqual(['message:c2', 'ticket:t1', 'claims']);
    expect(withClaims.summary).toEqual({ new: 2, skipped: 1 });

    const wholeSkip = skipEntry('t1', 1, ticketMark);
    const pendingWhole = emptyOutbox({ skips: { [skipKey(wholeSkip)]: wholeSkip } });
    const withPendingSkip = projectWebReviewQueue(response, pendingWhole);
    expect(withPendingSkip.summary).toEqual({ new: 0, skipped: 2 });
    expect(withPendingSkip.cards[0].skipped).toBe(true);
    expect(skipShownByQueue(response, wholeSkip, 1)).toBe(false);
    const ticket = response.entries[0];
    if (ticket.kind !== 'ticket' || !ticket.proposal) throw new Error('Expected a proposal');
    const message = ticket.messages[0];
    const skippedMessage = { ...message, skipped: true };
    const caughtUp = {
      ...ticket,
      skipped: true,
      proposal: { ...ticket.proposal, skipped: true },
      messages: [skippedMessage],
    };
    expect(skipShownByQueue({ ...response, entries: [caughtUp] }, wholeSkip, 1)).toBe(true);
    expect(skipShownByQueue({ ...response, entries: [response.entries[1]] }, wholeSkip, 1)).toBe(true);
    // Risk: The Boss moves the card back to new before this page reads the skip, and the accepted
    // skip then hides the card until a reload.
    expect(skipShownByQueue({ ...response, readStartedAt: 5 }, wholeSkip, 5)).toBe(false);
    expect(skipShownByQueue({ ...response, readStartedAt: 6 }, wholeSkip, 5)).toBe(true);

    const mixed = { ...ticket, messages: [skippedMessage] };
    const beforeRefresh = { ...response, entries: [mixed] };
    const decisions = new Set([decisionIdentity('t1', 1)]);
    expect(projectWebReviewQueue(beforeRefresh, emptyOutbox()).summary).toEqual({ new: 1, skipped: 0 });
    const decided = projectWebReviewQueue(beforeRefresh, emptyOutbox({ decisions }));
    expect(decided.summary).toEqual({ new: 0, skipped: 1 });
    expect(decided.cards[0]).toMatchObject({
      key: 'ticket:t1', skipped: true, item: { proposal: null, messages: [{ latest_sequence: 5 }] },
    });
    const refreshed = { ...mixed, proposal: null, skipped: true, skip_mark: message.skip_mark };
    expect(projectWebReviewQueue({ ...response, entries: [refreshed] }, emptyOutbox()).summary)
      .toEqual(decided.summary);

    const messageSkip = skipEntry('t1', 1, message.skip_mark);
    const pending = emptyOutbox({ decisions, skips: { [skipKey(messageSkip)]: messageSkip } });
    expect(skipShownByQueue(response, messageSkip, 1)).toBe(false);
    expect(skipShownByQueue(beforeRefresh, messageSkip, 1)).toBe(true);
    expect(projectWebReviewQueue({ ...response, entries: [ticket] }, pending).summary).toEqual(decided.summary);

    const newerMessage = { ...message, latest_sequence: 6, skip_mark: emptyMarks({ messages: { c1: 6 } }) };
    const newer = { ...ticket, messages: [newerMessage], skip_mark: { ...ticketMark, messages: { c1: 6 } } };
    const newerQueue = { ...response, entries: [newer] };
    expect(projectWebReviewQueue(newerQueue, pendingWhole).summary).toEqual({ new: 1, skipped: 0 });
    expect(projectWebReviewQueue(newerQueue, pending).summary).toEqual({ new: 1, skipped: 0 });

    const locallyHandled = projectWebReviewQueue(
      response,
      emptyOutbox({
        decisions,
        reads: { c1: { through: 5 } },
      }),
    );
    expect(locallyHandled.cards.map((card) => card.key)).toEqual(['message:c2']);
    expect(locallyHandled.summary).toEqual({ new: 0, skipped: 1 });
  });
});
