import type { Database } from '../../core/database/contracts.ts';
import type { HomeExecutorRegistry } from '../registry.ts';
import { list_machines } from '../../machines/data.ts';
import { AWAY, exchange, type Macs } from './channel.ts';

export function joined_macs(
  database: Database,
  executor: () => HomeExecutorRegistry | undefined,
): Macs {
  return {
    list: () =>
      database.read(list_machines).flatMap(({ machine_id, name }) => {
        const presence = executor()?.messages_presence(machine_id);
        return presence ? [{ machine_id, name, is_away: presence === 'away' }] : [];
      }),
    async ask(id, request, bytes) {
      const result = await executor()?.ask_mac_sources(
        id,
        {
          messages: true,
          show: null,
          imessage: false,
          contacts: false,
          key_sha256: '',
        },
        true,
      );
      if (!result?.relay || result.error) {
        result?.relay?.close();
        return { body: { error: result?.error || AWAY } };
      }
      return exchange(result.relay, request, bytes);
    },
  };
}
