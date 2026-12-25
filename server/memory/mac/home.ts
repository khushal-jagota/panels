/** The home end. GBrain asks an address of this machine, and the Mac of the source answers. */
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import type { MachineRelay } from '../../executor/relay.ts';
import type { MacSourcesRequest } from '../../executor/wire.generated.ts';
import {
  MAC_SOURCES,
  type MacChoice,
  type MacAddress,
  type MacSource,
  type MacSourceState,
} from '../contracts.ts';
import { lasting_port } from '../command.ts';
import type { MemoryFolder } from '../folder.ts';

const STATE_SECONDS = 10;

export interface MacSourcesOptions {
  readonly folder: MemoryFolder;
  macs(): readonly MacChoice[];
  /** Null when the Mac is away. */
  ask(
    machine_id: string,
    request: Omit<MacSourcesRequest, 'channel'>,
    opens_channel: boolean,
  ): Promise<{ readonly error: string | null; readonly relay: MachineRelay | null } | null>;
}
class MacAway extends Error {}

export class MacSources {
  readonly #options: MacSourcesOptions;
  readonly #doors = new Map<MacSource, net.Server>();
  readonly #relays = new Map<string, Promise<MachineRelay>>();
  constructor(options: MacSourcesOptions) {
    this.#options = options;
  }
  macs(): readonly MacChoice[] {
    return this.#options.macs();
  }

  /**
   * Tells each Mac what changed for it. One that is away hears it at a later call. The home stops
   * asking for a source at once.
   */
  async settle(): Promise<void> {
    for (const source of MAC_SOURCES)
      if (!this.#machine_of(source)) {
        this.#doors.get(source)?.close();
        this.#doors.delete(source);
      }
    const told = this.#told;
    const present = this.macs().filter(({ is_away }) => !is_away);
    for (const { machine_id } of present)
      if (String(told[machine_id] ?? '') !== String(this.#wanted(machine_id)))
        await this.#tell(machine_id, null).catch(() => {});
  }
  async state(source: MacSource): Promise<MacSourceState> {
    try {
      const { data } = (await this.#read_sources(source)) as {
        data: { id: string; state: string }[];
      };
      const state = data.find(({ id }) => id === source)?.state;
      if (state === 'ok') return { kind: 'ready' };
      if (state === 'not_determined') return { kind: 'not_asked' };
      if (['no_access', 'denied', 'restricted'].includes(state ?? '')) return { kind: 'no_access' };
      return {
        kind: 'failed',
        reason:
          state === 'missing' ? 'This Mac has no messages.' : `GBrain Helper answers "${state}".`,
      };
    } catch (error) {
      if (error instanceof MacAway) return { kind: 'away' };
      return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) };
    }
  }
  /** Opens the place on the Mac where the person allows it. */
  async show(source: MacSource): Promise<void> {
    const machine_id = this.#machine_of(source);
    if (machine_id !== undefined) await this.#tell(machine_id, source);
  }
  /** Where GBrain reads a source that is on. */
  async address(source: MacSource): Promise<MacAddress> {
    return { port: await this.#open_door(source), key: this.#key };
  }
  close(): void {
    for (const door of this.#doors.values()) door.close();
    this.#doors.clear();
    for (const relay of this.#relays.values())
      void relay.then(
        (open) => open.close('The home stopped.'),
        () => {},
      );
    this.#relays.clear();
  }

  #machine_of(source: MacSource): string | undefined {
    const choice = this.#options.folder.read_mac_sources()[source];
    return choice?.on ? choice.machine_id : undefined;
  }
  #wanted(machine_id: string): readonly MacSource[] {
    return MAC_SOURCES.filter((source) => this.#machine_of(source) === machine_id);
  }
  get #told() {
    return this.#options.folder.read_state()?.mac_told ?? {};
  }
  get #key(): string {
    const { folder } = this.#options;
    return (
      folder.read_state()?.mac_key ??
      folder.change_state({ mac_key: randomBytes(32).toString('hex') }).mac_key!
    );
  }

  /** A channel that is open stays, because GBrain can read the other source through it now. */
  #tell(machine_id: string, show: MacSource | null): Promise<unknown> {
    if (this.#relays.has(machine_id) || this.#wanted(machine_id).length === 0)
      return this.#request(machine_id, show, false);
    const forget = () => {
      if (this.#relays.get(machine_id) === relay) this.#relays.delete(machine_id);
    };
    const relay = this.#request(machine_id, show, true).then((opened) => {
      if (opened === null) throw new MacAway('The Mac opened no channel.');
      // A cut before the answer of the Mac gives no close event any more.
      if (opened.socket.readyState !== opened.socket.OPEN) throw new MacAway('The channel closed.');
      opened.socket.once('close', forget);
      return opened;
    });
    this.#relays.set(machine_id, relay);
    relay.catch(forget);
    return relay;
  }
  async #request(machine_id: string, show: MacSource | null, opens_channel: boolean) {
    const wanted = this.#wanted(machine_id);
    const answer = await this.#options.ask(
      machine_id,
      {
        key_sha256: createHash('sha256').update(this.#key).digest('hex'),
        imessage: wanted.includes('imessage'),
        contacts: wanted.includes('contacts'),
        show,
      },
      opens_channel,
    );
    if (answer === null) throw new MacAway('The Mac is away.');
    if (answer.error !== null) {
      answer.relay?.close();
      throw new Error(answer.error);
    }
    this.#options.folder.change_state({ mac_told: { ...this.#told, [machine_id]: wanted } });
    return answer.relay;
  }
  async #connect(source: MacSource) {
    const machine_id = this.#machine_of(source);
    if (machine_id === undefined) throw new Error('This source is off.');
    if (!this.#relays.has(machine_id)) void this.#tell(machine_id, null).catch(() => {});
    const relay = await this.#relays.get(machine_id)!;
    return relay.connect().catch(() => {
      throw new MacAway('The Mac went away.');
    });
  }

  #drop_relay(source: MacSource): void {
    const machine_id = this.#machine_of(source)!;
    const relay = this.#relays.get(machine_id);
    this.#relays.delete(machine_id);
    void relay?.then(
      (open) => open.close(),
      () => {},
    );
  }

  async #read_sources(source: MacSource): Promise<unknown> {
    const stream = await this.#connect(source);
    return new Promise((resolve, reject) => {
      const request = http.get(
        {
          path: '/v1/sources',
          headers: { host: 'mac', authorization: `Bearer ${this.#key}` },
          createConnection: () => stream as net.Socket,
          signal: AbortSignal.timeout(STATE_SECONDS * 1000),
        },
        (response) => {
          let text = '';
          response.setEncoding('utf8').on('data', (part: string) => (text += part));
          response.once('error', reject);
          response.once('end', () => {
            try {
              if (response.statusCode === 200) return resolve(JSON.parse(text));
            } catch {
              // Another program can have the port of the helper.
            }
            // The next question starts the helper again.
            this.#drop_relay(source);
            reject(new Error(`GBrain Helper answered ${response.statusCode}.`));
          });
        },
      );
      request.once('error', () => reject(new MacAway('The Mac went away.')));
    });
  }
  async #open_door(source: MacSource): Promise<number> {
    const open = this.#doors.get(source)?.address();
    if (open && typeof open === 'object') return open.port;
    const door = net.createServer((socket) => {
      socket.on('error', () => {});
      this.#connect(source).then(
        (stream) => {
          // GBrain can go away before the Mac answers, and then its socket says nothing more.
          if (socket.destroyed) return void stream.destroy();
          socket.once('close', () => stream.destroy());
          stream.once('close', () => socket.destroy());
          socket.pipe(stream).pipe(socket);
        },
        () => socket.destroy(),
      );
    });
    this.#doors.set(source, door);
    const { folder } = this.#options;
    const saved = folder.read_state()?.mac_ports;
    let port = saved?.[source];
    while (!(await listens(door, (port ??= lasting_port())))) port = undefined;
    if (port !== saved?.[source]) folder.change_state({ mac_ports: { ...saved, [source]: port } });
    return port;
  }
}
/** False when another program has the port. */
function listens(server: net.Server, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const refused = (error: NodeJS.ErrnoException) =>
      error.code === 'EADDRINUSE' ? resolve(false) : reject(error);
    server.once('error', refused);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', refused);
      resolve(true);
    });
  });
}
