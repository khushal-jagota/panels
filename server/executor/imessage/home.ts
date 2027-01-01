import type { Database } from '../../core/database/contracts.ts';
import type { HomeExecutorRegistry } from '../registry.ts';
import { UpdateProviderUnavailable } from '../../environments/updates/contracts.ts';
import { list_machines } from '../../machines/data.ts';
import {
  AWAY,
  exchange,
  INSTALL_HELPER,
  REFUSED_FOLDERS,
  SHOW_FOLDERS,
  type Macs,
  type Packet,
  type Request,
} from './channel.ts';

/** The page waits 60 seconds for the whole step. */
const DOWNLOAD_MS = 40_000;
const NOT_DOWNLOADED =
  'The home could not download Regular Staff Messages Helper. Check its internet connection and try again.';
const NOT_TRUSTED =
  'The download of Regular Staff Messages Helper failed its check, so nothing was installed. Try again.';

export function joined_macs(
  database: Database,
  executor: () => HomeExecutorRegistry | undefined,
): Macs {
  /** Until its next sign of life, a Mac that got the helper still looks like one without it. */
  const given = new Set<string>();
  const giving = new Map<string, Promise<string | undefined>>();
  const needs_helper = (id: string) =>
    !given.has(id) && executor()?.takes_messages_helper(id) === true;
  const ask = async (id: string, request: Request, bytes?: Buffer): Promise<Packet> => {
    const result = await executor()?.ask_mac_sources(
      id,
      // The other fields are from the time of GBrain Helper.
      { messages: true, show: null, imessage: false, contacts: false, key_sha256: '' },
    );
    if (!result?.relay || result.error) {
      result?.relay?.close();
      return { body: { error: result?.error || AWAY } };
    }
    return exchange(result.relay, request, bytes);
  };
  const give_helper = async (id: string): Promise<string | undefined> => {
    let helper: Buffer;
    const limit = AbortSignal.timeout(DOWNLOAD_MS);
    try {
      helper = await executor()!.update_service_for(id)!.messages_helper(limit);
    } catch (error) {
      console.warn('The Messages helper was not downloaded', error);
      return limit.aborted || error instanceof UpdateProviderUnavailable
        ? NOT_DOWNLOADED
        : NOT_TRUSTED;
    }
    const { body } = await ask(id, { action: INSTALL_HELPER }, helper);
    if (!body.error) given.add(id);
    return body.error;
  };
  return {
    list: () =>
      database.read(list_machines).flatMap(({ machine_id, name }) => {
        const presence = executor()?.messages_presence(machine_id);
        if (presence) return [{ machine_id, name, is_away: presence === 'away' }];
        if (!executor()?.takes_messages_helper(machine_id)) return [];
        const is_missing = needs_helper(machine_id);
        return [{ machine_id, name, is_away: false, ...(is_missing && { needs_helper: true }) }];
      }),
    async ask(id, request, bytes) {
      const is_for_helper = ![REFUSED_FOLDERS, SHOW_FOLDERS].includes(request.action);
      if (is_for_helper && needs_helper(id)) {
        let gift = giving.get(id);
        if (!gift) {
          gift = give_helper(id).finally(() => giving.delete(id));
          giving.set(id, gift);
        }
        const error = await gift;
        if (error) return { body: { error } };
      }
      return ask(id, request, bytes);
    },
  };
}
