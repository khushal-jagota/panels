import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { SpawnOptions } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { create_connections } from '../../connections/compose.ts';
import { invented_mac } from '../../connections/testing/messages_mac.ts';
import { ConversationHttpWriteScope } from '../../conversation/http/writes.ts';
import { loadConfig } from '../../core/config.ts';
import { remove_gbrain_helper } from '../../executor/imessage/gbrain_helper.ts';
import { OneShotChildren } from '../../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { MemorySources } from '../../memory_sources/index.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { saved_keys_at } from '../../testing/saved_keys.ts';
import { setup } from '../../tests/conversation_core_fixture.ts';
import type { MacAddress, MacSource, MemoryReading } from '../contracts.ts';
import { MemoryFolder } from '../folder.ts';
import { MacDoor } from './door.ts';

const stops: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  vi.useRealTimers();
});
/** The connections, the address and the requests are real. The Mac and GBrain are invented. */
async function home_with_mac(gbrain: (source: MacSource, address: MacAddress) => Promise<void>) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const root = mkdtempSync(join(tmpdir(), 'memory-mac-'));
  stops.push(() => rmSync(root, { recursive: true, force: true }));
  const { core, database, database_path } = setup();
  const db_path = `${database_path}.home/db.sqlite`;
  const mac = await invented_mac();
  stops.push(() => mac.close());
  let now = 1_800_000_000;
  const connections = create_connections(
    {
      ...{ database, core, now: () => now, macs: mac.macs },
      config: Object.assign(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' }), { db_path }),
      writes: new ConversationHttpWriteScope(),
      child_processes: new ChildProcesses(),
      saved_keys: saved_keys_at(database, db_path),
    },
    {},
    () => ({
      call: async () => Promise.reject(new Error('no connector')),
      rest: async () => {},
      stop: async () => {},
    }),
  );
  const folder = new MemoryFolder(join(root, 'planner.db'));
  folder.make();
  const door = new MacDoor(folder);
  const sources = new MemorySources({ database, connections, now: () => now });
  const reading = {
    time_zone: 'UTC',
    read_mac: (source, read) => door.open(source, read, (address) => gbrain(source, address)),
  } as MemoryReading;
  stops.push(() => sources.close());
  return {
    ...{ mac, connections, sources, folder, reading },
    row: () => sources.view().accounts[0],
    connect: async () =>
      await connections.accounts.connect_with_fields({
        ...{ service: 'imessage', account_id: null, mcp_address: null },
        ...{ auth_type: 'custom_credential', fields: { machine_id: 'mac' } },
      }),
    async wait(minutes: number) {
      now += minutes * 60;
      await connections.imessage.look(60);
      vi.advanceTimersByTime(60_000);
      await sources.settled();
    },
  };
}
const ask = async ({ port, key }: MacAddress, path: string, options: RequestInit = {}) =>
  await fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { authorization: `Bearer ${key}` },
    ...options,
  });

// Risk: the memory gets more than its reads, or contacts that the person did not turn on.
// Risk: the helper does not find a chat with a space in its id, so its messages are never read.
// Risk: a Mac that sleeps during a read looks broken, and its messages wait although it is back.
test('GBrain reads a connected Mac only with the choice of the person, and the Mac can sleep', async () => {
  let works = async (_source: MacSource, _address: MacAddress) => {};
  const reads: MacSource[] = [];
  const home = await home_with_mac(async (source, address) => {
    reads.push(source);
    await works(source, address);
  });
  const { mac, sources, reading, row, wait } = home;
  sources.start(() => reading);
  mac.access.disk = true;
  const { account_id } = await home.connect();
  expect(row()).toMatchObject({ learns: false, mac: { learns_contacts: false, sending: false } });
  await wait(1);
  expect(reads).toEqual([]);

  await sources.change({ account_id, learns: true });
  await sources.change({ account_id, learns_contacts: true });
  works = async (_, address) => {
    expect((await ask(address, '/v1/imessage/threads?limit=2')).status).toBe(200);
    // GBrain writes a space as "+" and a plus as "%2B". The helper reads "+" as a plus.
    await ask(address, '/v1/imessage/thread?thread_id=Garden+Shop&since_rowid=1');
    await ask(address, '/v1/imessage/thread?thread_id=%2B15550100001');
    expect((await ask({ ...address, key: 'other' }, '/v1/imessage/threads')).status).toBe(401);
    for (const [path, options] of [
      ['/v1/imessage/threads', { method: 'POST' }],
      ['/v1/contacts/changes', {}],
      ['/v1/imessage/attachment', {}],
      ['/v1/admin/send', {}],
    ] as const)
      await expect(
        ask(address, path, options).then(({ ok }) => {
          if (!ok) throw new Error('refused');
        }),
      ).rejects.toThrow();
  };
  await wait(1);
  // macOS did not allow the contacts, so nothing asks for them.
  expect(reads).toEqual(['imessage']);
  expect(mac.asked).toEqual([
    '/v1/imessage/threads?limit=2',
    '/v1/imessage/thread?thread_id=Garden%20Shop&since_rowid=1',
    '/v1/imessage/thread?thread_id=%2B15550100001',
  ]);

  mac.access.contacts = true;
  works = async (source, address) => {
    if (source === 'contacts')
      expect((await ask(address, '/v1/contacts/changes?limit=200')).status).toBe(200);
  };
  await wait(2);
  expect(reads).toEqual(['imessage', 'contacts']);
  expect(row()).toMatchObject({ unreadable: false, mac: { access: { contacts: true } } });

  works = async () => {
    mac.sleep();
    throw new Error('The Mac went away');
  };
  await wait(15);
  expect(row()).toMatchObject({ unreadable: false, mac: { is_away: true } });
  works = async () => {};
  const before = reads.length;
  mac.wake();
  await wait(16);
  expect(reads.length).toBeGreaterThan(before);
  await sources.change({ account_id, learns: false });
  await sources.change({ account_id, learns_contacts: false });
  const last = reads.length;
  await wait(30);
  expect(reads).toHaveLength(last);
});

/** The app of another maker, or one that another program still uses, must stay. */
async function check_what_goes_away() {
  const children = new OneShotChildren();
  stops.push(async () => {
    children.seal();
    await children.settled();
  });
  for (const [team, tokens, stays] of [
    ['OURTEAM123', ['panels', 'regular-staff'], false],
    ['OURTEAM123', ['panels', 'another program'], true],
    ['OTHERTEAM1', ['panels'], true],
  ] as const) {
    const home = mkdtempSync(join(tmpdir(), 'gbrain-helper-'));
    stops.push(() => rmSync(home, { recursive: true, force: true }));
    const app = join(home, 'Applications/GBrain Helper.app');
    const folder = join(home, 'Library/Application Support/GBrain Helper');
    for (const path of [app, folder]) mkdirSync(path, { recursive: true });
    const config = { tokens: tokens.map((name) => ({ name })) };
    writeFileSync(join(folder, 'config.json'), JSON.stringify(config));
    const ran: string[] = [];
    const mac = {
      signal: children.signal,
      spawn: (command: string, args: readonly string[], options: SpawnOptions) => {
        ran.push(command.split('/').at(-1)!);
        const says = `TeamIdentifier=${args.at(-1) === app ? team : 'OURTEAM123'}`;
        return children.spawn('/bin/sh', ['-c', `echo ${says} >&2`], options);
      },
    } as OwnedOneShotChildren;
    await remove_gbrain_helper('ours.app', home, mac);
    expect([existsSync(app), existsSync(folder)]).toEqual([stays, stays]);
    expect(ran.slice(2)).toEqual(stays ? [] : ['gbrain-apple-helper', 'tccutil']);
  }
}

// Risk: a home that read with GBrain Helper gets a second copy of its pages, loses its choice,
// lets an agent send, or loses an app that Regular Staff did not install.
test('a home that read with GBrain Helper gets the same Mac as one connection', async () => {
  const addresses: MacAddress[] = [];
  const { mac, sources, folder, reading, connections, row, wait } = await home_with_mac(
    async (_, address) => void addresses.push(address),
  );
  folder.change_state({ mac_key: 'saved', mac_ports: { imessage: 23_457 } });
  writeFileSync(
    folder.mac_sources_file,
    JSON.stringify({
      imessage: { machine_id: 'mac', on: true },
      contacts: { machine_id: 'mac', on: true },
    }),
  );
  mac.access.automation = true;
  const old = {
    read: () => folder.read_mac_sources(),
    forget: () => rmSync(folder.mac_sources_file),
  };
  sources.start(() => reading, old);
  await vi.waitFor(() => expect(existsSync(folder.mac_sources_file)).toBe(false));
  expect(connections.accounts.list()).toHaveLength(1);
  expect(row()).toMatchObject({ learns: true, mac: { learns_contacts: true, sending: false } });
  await wait(1);
  expect(row()!.mac).toMatchObject({
    access: { disk: false, contacts: false },
    reading_stopped: true,
  });
  expect(addresses).toEqual([]);
  // The person allows the one helper, and GBrain goes on at the same address with the same key.
  await connections.imessage.setup('mac', 'disk');
  await wait(1);
  expect(addresses).toEqual([{ port: 23_457, key: 'saved' }]);
  await check_what_goes_away();
});
