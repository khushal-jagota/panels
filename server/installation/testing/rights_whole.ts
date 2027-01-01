/** Test branch only: what a person sees about lost rights of a Mac through one whole update. Invented accounts. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { connection_paths, seal_with, unseal_with } from '../../connections/vault.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { INSTALLED_NAMES } from '../names.ts';
import { allow_contacts, contact_records, invented_messages, signature } from './rights_records.ts';

type Who = 'home' | 'joined';
const WHO: Who[] = ['home', 'joined'];
const SENDER = 'mira@example.com';
const APPS = [
  INSTALLED_NAMES.mac_joined_machine_app.newest,
  ...INSTALLED_NAMES.mac_joined_machine_app.earlier,
];

export async function rights_in_an_update(o: {
  evidence: string;
  url: string;
  root: string;
  joined: string;
  candidate: string;
  /** The data folder of each machine, which an update can move. */
  states(): Record<Who, string>;
}) {
  const ids: Record<Who, string> = { home: HOME_MACHINE_ID, joined: o.joined };
  const database = join(o.root, 'data/planner.db');
  const facts: Record<string, unknown> = {};
  const checks: Record<string, boolean> = {};
  const save = async () => {
    await writeFile(join(o.evidence, 'rights.json'), JSON.stringify(facts, null, 2));
    await writeFile(join(o.evidence, 'rights-checks.json'), JSON.stringify(checks, null, 2));
  };
  const say = async (name: string, value: unknown) => {
    facts[name] = value;
    console.log('RIGHTS', name, JSON.stringify(value));
    await save();
  };
  /** All checks run, and the last step fails if one of them does not hold. */
  const check = async (name: string, holds: boolean) => {
    checks[name] = holds;
    console.log('RIGHTS CHECK', holds ? 'yes' : 'NO', name);
    await save();
  };
  const call = async (path: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const response = await fetch(o.url + path, {
      method,
      ...(body
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
      signal: AbortSignal.timeout(70_000),
    });
    const text = await response.text();
    return { ok: response.ok, body: text ? JSON.parse(text) : null };
  };
  const setup = async (who: Who) =>
    (await call('/api/connections/imessage/setup', { machine_id: ids[who], action: 'status' }))
      .body;
  const app_of = async (who: Who) => {
    const state = o.states()[who];
    const { runtime_path } = JSON.parse(
      await readFile(join(state, 'updates/selection.json'), 'utf8'),
    );
    const app = APPS.map((name) =>
      join(runtime_path, 'launcher', name, 'Contents/Helpers/Regular Staff Messages Helper.app'),
    ).find((path) => existsSync(path));
    assert.ok(app, `No helper in ${runtime_path}`);
    return app;
  };
  /** macOS keeps this right under the app around the helper, and asks both programs for their signature. */
  const allow = async (who: Who) => {
    const helper = await app_of(who);
    const around = helper.slice(0, helper.indexOf('/Contents/Helpers/'));
    return [await allow_contacts(around), await allow_contacts(helper)];
  };
  const accounts = new Map<Who, string>();
  const rows = () => {
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      const has = db
        .prepare("SELECT 1 FROM pragma_table_info('connection_accounts') WHERE name='mac_rights'")
        .get();
      return Object.fromEntries(
        [...accounts].map(([who, id]) => [
          who,
          has
            ? (db
                .prepare('SELECT mac_rights AS r FROM connection_accounts WHERE account_id=?')
                .get(id)?.r ?? null)
            : 'the public version has no such field',
        ]),
      );
    } finally {
      db.close();
    }
  };
  const again = async (who: Who) =>
    (await call(`/api/connections/imessage/allow-again/${ids[who]}`)).body;
  const in_list = async () => {
    const listed = (await call('/api/connections')).body.accounts;
    return Object.fromEntries(
      [...accounts].map(([who, id]) => [
        who,
        listed.find((a: { account_id: string }) => a.account_id === id)?.mac ?? null,
      ]),
    );
  };
  const until = async (ready: () => Promise<boolean>, seconds: number) => {
    const end = performance.now() + seconds * 1000;
    while (performance.now() < end) {
      if (await ready().catch(() => false)) return true;
      await delay(500);
    }
    return false;
  };
  const pictures = async (name: string) => {
    const browser = await chromium.launch();
    const words: Record<string, unknown> = {};
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      for (const who of WHO) {
        await page.goto(`${o.url}/#/settings/machines/${ids[who]}`);
        await page.locator('[data-shell-status]').first().waitFor({ state: 'attached' });
        await page.waitForTimeout(5_000);
        words[who] = await page.locator('.allow-again').allInnerTexts();
        words[who + ' button'] = await page.locator('.allow-again button').allInnerTexts();
        words.cards = await page.locator('[data-shell-status] .status-card').allInnerTexts();
        await page.screenshot({
          path: join(o.evidence, `rights-${name}-${who}.png`),
          animations: 'disabled',
        });
      }
    } finally {
      await browser.close();
    }
    return words as Record<Who | 'cards', string[]>;
  };
  const look = async (name: string) => {
    const seen = {
      joined: await again('joined'),
      home: await again('home'),
      list: await in_list(),
      saved: rows(),
    };
    const words = await pictures(name);
    await say(name, { ...seen, words });
    return { ...seen, words };
  };
  const SAVED = JSON.stringify({ program: null, disk: true, contacts: true });
  const timeline: unknown[] = [];
  let watching = false;
  let watcher: Promise<void> = Promise.resolve();

  return {
    /** On the public version, after an update that gave both machines its package. */
    async connect() {
      await say('messages', invented_messages());
      await say('macs of the public version', (await call('/api/connections/imessage/macs')).body);
      for (const who of WHO) {
        await say(`public helper of ${who}`, signature(await app_of(who)));
        await say(`public ${who}, before the record`, await setup(who));
      }
      for (const who of WHO) await say(`record for ${who}`, await allow(who));
      for (const who of WHO) {
        const answer = await setup(who);
        await say(`public ${who}, contacts allowed`, answer);
        await check(
          `public ${who} can read names`,
          answer?.access?.contacts === true && answer.access.disk === true,
        );
        const made = await call('/api/connections/keys', {
          service: 'imessage',
          auth_type: 'custom_credential',
          fields: { machine_id: ids[who] },
        });
        assert.ok(made.ok, JSON.stringify(made.body));
        accounts.set(who, made.body.account_id ?? made.body.account.account_id);
      }
      // A Mac at GitHub has no account of Apple, so the address that sends is invented in the saved login.
      const key = await readFile(connection_paths(database).key);
      const db = new DatabaseSync(database);
      try {
        db.exec('PRAGMA busy_timeout=10000');
        const id = accounts.get('home')!;
        const row = db
          .prepare('SELECT sealed_login AS l FROM connection_accounts WHERE account_id=?')
          .get(id)!;
        const real = key.length === 32 ? key : Buffer.from(key.toString('utf8').trim(), 'base64');
        const login = JSON.parse(unseal_with(real, String(row.l))!);
        db.prepare(
          'UPDATE connection_accounts SET sealed_login=?,name=?,provider_account_id=? WHERE account_id=?',
        ).run(seal_with(real, JSON.stringify({ ...login, account: SENDER })), SENDER, SENDER, id);
      } finally {
        db.close();
      }
      await say('accounts of the public version', await in_list());
    },
    /** Reads only the saved rows and the state of the update, so that it does not ask a Mac itself. */
    watch() {
      watching = true;
      watcher = (async () => {
        let last = '';
        while (watching) {
          const seen: Record<string, unknown> = {};
          try {
            seen.saved = rows();
          } catch {
            seen.saved = 'not now';
          }
          const status = await fetch(o.url + '/api/updates', { signal: AbortSignal.timeout(2_000) })
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);
          seen.home_runs =
            status && (status.app_sha === o.candidate ? 'the new version' : 'the public version');
          seen.update = status?.attempt?.state ?? null;
          for (const who of WHO) {
            const m = status?.machines?.find(
              (x: { machine_id: string }) => x.machine_id === ids[who],
            );
            seen[who] =
              m && `${m.state}${m.present ? '' : ', away'}, ${String(m.build_id).slice(0, 8)}`;
          }
          if (JSON.stringify(seen) !== last) {
            last = JSON.stringify(seen);
            timeline.push({ at: new Date().toISOString(), ...seen });
            await writeFile(
              join(o.evidence, 'rights-timeline.json'),
              JSON.stringify(timeline, null, 1),
            );
          }
          await delay(250);
        }
      })();
    },
    /** The whole update failed and went back, or later only the one of the joined Mac. */
    async after_a_way_back() {
      const { app_sha } = (await call('/api/updates')).body;
      if (app_sha !== o.candidate) {
        for (const who of WHO) {
          await until(async () => (await setup(who))?.access?.contacts === true, 60);
          const answer = await setup(who);
          await say(`home went back, ${who}`, answer);
          await check(
            `after the way back of the home, ${who} keeps its rights`,
            answer?.access?.contacts === true,
          );
        }
        return;
      }
      await say('the joined Mac went back, saved rows', rows());
      await until(async () => (await again('joined')) !== undefined, 60);
      const seen = await look('joined-went-back');
      await check(
        'the joined Mac went back, its page asks nothing',
        !seen.joined?.waits && seen.words.joined.length === 0,
      );
      await check(
        'the joined Mac went back, its account asks nothing',
        !(seen.list.joined as any)?.allow_again,
      );
      await check(
        'the joined Mac went back, its names are there',
        (seen.list.joined as any)?.access?.contacts === true,
      );
    },
    async after_the_update() {
      watching = false;
      await watcher;
      for (const who of WHO) {
        const installing = timeline.findIndex(
          (t: any) =>
            t.home_runs === 'the new version' &&
            /^(installing|trial|checking|current)/.test(t[who] ?? ''),
        );
        await say(
          `first saved answer of ${who}`,
          timeline.find((t: any) => t.saved?.[who] === SAVED) ?? null,
        );
        await say(`first install of ${who}`, timeline[installing] ?? null);
        await say(`new helper of ${who}`, signature(await app_of(who)));
      }
      await until(async () => !!(await again('joined')).waits, 90);
      const first = await look('after-the-update');
      const rights = (seen: any) =>
        seen?.waits?.messages?.rights?.map((r: any) => `${r.right} ${r.state}`).join(', ');
      await say('rights after the update', {
        home: rights(first.home),
        joined: rights(first.joined),
      });
      await check('the home saved the answer of the joined Mac', first.saved.joined === SAVED);
      await check('the home saved the answer of its own Mac', first.saved.home === SAVED);
      await check(
        'the joined page lists only what was allowed',
        rights(first.joined) === 'disk allowed, contacts missing',
      );
      await check(
        'the page of the home lists only what was allowed',
        /^sending (missing|closed), disk allowed, contacts missing$/.test(rights(first.home) ?? ''),
      );
      for (const who of WHO)
        await check(
          `${who}: no "Not sure?"`,
          (first as any)[who]?.waits?.messages?.known === true &&
            !first.words[who].join().includes('Not sure?'),
        );
      await check('the card is there', first.words.cards.length > 0);
      for (const who of WHO) await say(`record of the new ${who}`, await allow(who));
      const gone = await until(async () => (await again('joined')).waits === null, 60);
      const names = await until(
        async () => rights(await again('home'))?.endsWith('contacts allowed'),
        60,
      );
      const second = await look('names-allowed-again');
      await check(
        'nothing is left on the joined Mac, its page goes',
        gone && second.words.joined.length === 0,
      );
      await check(
        'the joined account asks nothing more',
        !(second.list.joined as any)?.allow_again,
      );
      await check(
        'the line of the home says Allowed',
        names && /Contact names\s+✓ Allowed/.test(second.words.home.join()),
      );
      // "Send messages" cannot come back under this signature, so the person takes this account away.
      const removed = await call(
        `/api/connections/accounts/${accounts.get('home')}`,
        undefined,
        'DELETE',
      );
      assert.ok(removed.ok, JSON.stringify(removed.body));
      accounts.delete('home');
      await until(async () => (await again('home')).waits === null, 60);
      const last = await look('nothing-left');
      await check(
        'nothing is left, both pages and the card are gone',
        last.words.joined.length === 0 &&
          last.words.home.length === 0 &&
          !last.words.cards.join().includes('iMessage'),
      );
      await say('records of contacts', contact_records());
    },
    finish() {
      const failed = Object.entries(checks)
        .filter(([, holds]) => !holds)
        .map(([name]) => name);
      assert.deepEqual(failed, [], 'Checks of the rights');
    },
  };
}
