import { expect, vi } from 'vitest';
import type { Database } from '../../core/database/contracts.ts';
import { UpdateProviderUnavailable } from '../../environments/updates/contracts.ts';
import { joined_macs } from '../../executor/imessage/home.ts';
import type { HomeExecutorRegistry } from '../../executor/registry.ts';
import { list_machines } from '../../machines/data.ts';
import type { invented_mac } from './messages_mac.ts';

// Risk: a new Mac has no helper, and the person reads no reason when its download fails or its
// signature is wrong. Two questions at once bring it two times. A file larger than the buffers of
// the channel never arrives.
export async function check_helper_on_a_new_mac(
  database: Database,
  mac: Awaited<ReturnType<typeof invented_mac>>,
) {
  const { machine_id, name } = database.read(list_machines)[0]!;
  const download = vi.fn<() => Promise<Buffer>>();
  const registry = {
    messages_presence: () => null,
    takes_messages_helper: (id: string) => id === machine_id,
    update_service_for: () => ({ messages_helper: download }),
    ask_mac_sources: async () => ({ error: null, relay: await mac.relay() }),
  } as unknown as HomeExecutorRegistry;
  const macs = joined_macs(database, () => registry);
  const look = async () => (await macs.ask(machine_id, { action: 'status' })).body;
  const waits = [{ machine_id, name, is_away: false, needs_helper: true }];
  expect(macs.list()).toEqual(waits);
  // The page of this Mac asks for the folders, and that question brings no helper.
  expect((await macs.ask(machine_id, { action: 'folders' })).body.folders).toEqual([]);
  expect(download).not.toHaveBeenCalled();

  const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
  download.mockRejectedValueOnce(new UpdateProviderUnavailable('offline'));
  expect((await look()).error).toContain('could not download');
  download.mockRejectedValueOnce(new Error('The Messages helper differs from its release.'));
  expect((await look()).error).toContain('failed its check, so nothing was installed');
  quiet.mockRestore();
  expect(mac.helpers).toEqual([]);
  download.mockResolvedValueOnce(Buffer.from('changed'));
  expect((await look()).error).toBe('The signature is not right.');
  expect(macs.list()).toEqual(waits);

  download.mockResolvedValue(Buffer.from('signed'.padEnd(1_000_000)));
  for (const { access, error } of await Promise.all([look(), look()]))
    expect([access?.disk, error]).toEqual([mac.access.disk, undefined]);
  expect(mac.helpers).toEqual(['changed', 'signed']);
  expect(macs.list()).toEqual([{ machine_id, name, is_away: false }]);
}
