/** Test branch only: the Messages helper and the name of Regular Staff Computer through one whole update. Invented accounts. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { INSTALLED_NAMES } from '../names.ts';
import { allow_contacts, contact_records, invented_messages, signature } from './rights_records.ts';

type Who = 'home' | 'joined';
const WHO: Who[] = ['home', 'joined'];
const APPS = [
  INSTALLED_NAMES.mac_joined_machine_app.newest,
  ...INSTALLED_NAMES.mac_joined_machine_app.earlier,
];

export async function helper_in_the_move(o: {
  evidence: string;
  url: string;
  joined: string;
  candidate: string;
  /** The data folder of each machine, which an update can move. */
  states(): Record<Who, string>;
}) {
  const ids: Record<Who, string> = { home: HOME_MACHINE_ID, joined: o.joined };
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
  const launcher_of = async (who: Who) => {
    const { runtime_path } = JSON.parse(
      await readFile(join(o.states()[who], 'updates/selection.json'), 'utf8'),
    );
    return join(runtime_path, 'launcher');
  };
  const app_of = async (who: Who) => {
    const app = join(await launcher_of(who), 'Regular Staff Messages Helper.app');
    assert.ok(existsSync(app), `No helper at ${app}`);
    return app;
  };
  const computer_of = async (who: Who) => {
    const folder = await launcher_of(who);
    const app = APPS.map((name) => join(folder, name)).find((path) => existsSync(path));
    assert.ok(app, `No Regular Staff Computer in ${folder}`);
    return app;
  };
  const id_of = (bundle: string) =>
    signature(bundle)
      .find((line) => line.startsWith('Identifier='))
      ?.slice('Identifier='.length);
  const ids_now = async (who: Who) => ({
    helper: id_of(await app_of(who)),
    computer: id_of(await computer_of(who)),
  });
  const COMPUTER = INSTALLED_NAMES.mac_joined_machine_app_identifier;
  const HELPER = INSTALLED_NAMES.mac_messages_helper_identifier.newest;
  let records: string[] = [];
  const accounts = new Map<Who, string>();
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
        words[who] = await page.locator('.allow-folders').allInnerTexts();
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
    const seen = { list: await in_list(), words: await pictures(name) };
    await say(name, seen);
    return seen;
  };
  return {
    /** On the public version, after an update that gave both machines its package. */
    async connect() {
      await say('messages', invented_messages());
      for (const who of WHO) {
        const now = await ids_now(who);
        await say(`public programs of ${who}`, now);
        await check(
          `public ${who}: the helper has its new ID, and the computer program its earlier one`,
          now.helper === HELPER && COMPUTER.earlier.some((id) => id === now.computer),
        );
      }
      await say('record of the permission', await allow_contacts(await app_of('home')));
      records = contact_records();
      await say('records', records);
      for (const who of WHO) {
        const answer = await setup(who);
        await say(`public ${who}, contacts allowed`, answer);
        await check(`public ${who} can read names`, answer?.access?.contacts === true);
        const made = await call('/api/connections/keys', {
          service: 'imessage',
          auth_type: 'custom_credential',
          fields: { machine_id: ids[who] },
        });
        assert.ok(made.ok, JSON.stringify(made.body));
        accounts.set(who, made.body.account_id ?? made.body.account.account_id);
      }
    },
    /** The whole update failed and went back, or later only the one of the joined Mac. */
    async after_a_way_back() {
      const { app_sha } = (await call('/api/updates')).body;
      const back: Who[] = app_sha === o.candidate ? ['joined'] : WHO;
      const what = app_sha === o.candidate ? 'the joined Mac went back' : 'the home went back';
      for (const who of back) {
        await until(async () => (await setup(who))?.access?.contacts === true, 60);
        const [answer, now] = [await setup(who), await ids_now(who)];
        await say(`${what}, ${who}`, { answer, now });
        await check(
          `${what}: ${who} keeps the permission of the helper`,
          answer?.access?.contacts === true,
        );
        await check(
          `${what}: ${who} has the earlier ID of the computer program`,
          COMPUTER.earlier.some((id) => id === now.computer),
        );
      }
      await check(
        `${what}: the records of macOS are the same`,
        contact_records().join() === records.join(),
      );
    },
    async after_the_update() {
      for (const who of WHO) {
        await until(async () => (await setup(who))?.access?.contacts === true, 60);
        const [answer, now] = [await setup(who), await ids_now(who)];
        await say(`after the update, ${who}`, { answer, now, state: o.states()[who] });
        await check(
          `after the update: ${who} keeps the permission of the helper, and nobody is asked`,
          answer?.access?.contacts === true && now.helper === HELPER,
        );
        await check(
          `after the update: ${who} has the new ID of the computer program`,
          now.computer === COMPUTER.newest,
        );
      }
      await check(
        'after the update: the records of macOS are the same',
        contact_records().join() === records.join(),
      );
      const seen = await look('after-the-update');
      await check(
        'after the update: no card and no row asks for iMessage',
        !seen.words.cards.join().includes('iMessage') &&
          Object.values(seen.list).every((mac: any) => mac && !mac.reading_stopped),
      );
      await check(
        'after the update: both pages of the Mac ask nothing',
        seen.words.home.length === 0 && seen.words.joined.length === 0,
      );
    },
    finish() {
      const failed = Object.entries(checks)
        .filter(([, holds]) => !holds)
        .map(([name]) => name);
      assert.deepEqual(failed, [], 'Checks of the rights');
    },
  };
}
