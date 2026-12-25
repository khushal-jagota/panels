/** Boxes at Fly. Nothing outside this folder knows how Fly makes, reaches or removes one. */
import { randomUUID } from 'node:crypto';
import type { Duplex, Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createWebSocketStream } from 'ws';
import type { BoxSeller, OpenLink, ScriptResult } from '../contracts.ts';
import { BoxRefusal } from '../contracts.ts';
import { box_path, FlyApi, open_socket } from './api.ts';
import type { UseLogin } from './api.ts';
import { run_command } from './command.ts';
import { box_is_gone, needs_sprites_2 } from './refusals.ts';

export type { UseLogin } from './api.ts';

/**
 * The box's own address leads to the service of this name. The address of any other service holds
 * the name of the box and of the organization, and becomes longer than a host name can be.
 */
const LINK = 'http';
const LONGEST_LINK_SECONDS = 24 * 60 * 60;
/** Fly keeps a command and its box awake when the connection drops, so each command needs an end. */
const COMMAND_SECONDS = 600;
/** A program that just started again can cut the first try. */
const LINK_TRIES = 3;
const LINK_TRY_MILLISECONDS = 1000;
/** One piece must arrive before its command ends, so a slow line needs small ones: 14 KB a second. */
const PIECE_BYTES = 8 * 1024 * 1024;
/** The script comes as the input, because an address and an argument have a size limit. */
const RUN = 'script=$(cat); exec </dev/null; eval "$script"';

export function fly_boxes({ use, address }: { use: UseLogin; address?: string }): BoxSeller {
  return new FlyBoxes(new FlyApi(use, address));
}
/** Zero: this login cannot make the key that each link needs, so `connect` can never work. */
export async function link_key_seconds(use: UseLogin, address?: string): Promise<number> {
  return (await read_login(new FlyApi(use, address))).max_child_ttl;
}
const read_login = async (api: FlyApi) =>
  (await api.request('GET', '/tokens/self')) as {
    expires_at?: string | null;
    max_child_ttl: number;
  };

class FlyBoxes implements BoxSeller {
  /**
   * Fly holds a box awake for a fixed time only, so this asks again before the time ends.
   * The search path of the machine code does not have the folder of this program.
   */
  readonly stay_awake_command = [
    '/bin/sh',
    '-c',
    'while :; do /.sprite/bin/sprite-env keep-awake --for 3m || exit; sleep 60; done',
  ];
  private readonly api: FlyApi;
  constructor(api: FlyApi) {
    this.api = api;
  }

  async make(name: string): Promise<void> {
    const found = await this.api.box(name);
    if (found) {
      if (found.status === 'deleting')
        throw new BoxRefusal('busy', 'Fly.io still deletes the earlier cloud computer.', 5);
      if (found.backend === 'sprites_1') throw needs_sprites_2();
      return;
    }
    const made = (await this.api
      .request('POST', '/sprites', { name })
      .catch(async (error: unknown) => {
        // Another try can have made it since the look above.
        const other = error instanceof BoxRefusal && error.kind === 'other';
        const box = other ? await this.api.box(name) : null;
        if (box === null) throw error;
        return box;
      })) as Record<string, unknown> | null;
    if (made?.backend !== 'sprites_1') return;
    await this.remove(name);
    throw needs_sprites_2();
  }
  async run(name: string, script: string): Promise<ScriptResult> {
    return await this.command(name, ['/bin/sh', '-lc', RUN], [Buffer.from(script)]);
  }
  async write(name: string, path: string, source: Readable): Promise<void> {
    const partial = `${path}.${randomUUID()}.part`;
    const step = async (script: string, input: AsyncIterable<Buffer> | Iterable<Buffer>) => {
      const command = ['/bin/sh', '-c', script, 'sh', partial, path];
      const { exit_code, stderr } = await this.command(name, command, input);
      if (exit_code !== 0)
        throw new BoxRefusal('other', `The cloud computer could not save a file: ${stderr.trim()}`);
    };
    const parts = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    let size = 0;
    let more = true;
    async function* piece(): AsyncGenerator<Buffer> {
      for (let sent = 0; sent < PIECE_BYTES;) {
        const { done, value } = await parts.next();
        if (done) return void (more = false);
        sent += value.length;
        size += value.length;
        yield value;
      }
    }
    try {
      await step('mkdir -p "$(dirname "$1")" && : > "$1"', []);
      while (more) await step('cat >> "$1"', piece());
      await step(`[ "$(wc -c < "$1")" -eq ${size} ] && mv -f "$1" "$2"`, []);
    } catch (error) {
      source.destroy();
      await step('rm -f "$1"', []).catch(() => undefined);
      throw error;
    }
  }
  private async command(
    name: string,
    command: readonly string[],
    input: AsyncIterable<Buffer> | Iterable<Buffer>,
  ): Promise<ScriptResult> {
    const limited = ['timeout', String(COMMAND_SECONDS), ...command];
    return await this.api.about(name, () => run_command(this.api, name, limited, input));
  }
  async start_link(
    name: string,
    { command, port }: { command: readonly string[]; port: number },
  ): Promise<void> {
    const service = `${box_path(name)}/services/${LINK}`;
    await this.api.about(name, async () => {
      await this.api.request('PUT', service, {
        endpoint: { port, protocol: 'http' },
        process: { argv: command },
        restart: 'always',
      });
      // The same command can start a newer program.
      await this.api.request('POST', `${service}/restart`);
    });
  }
  async connect(name: string): Promise<OpenLink> {
    return await this.api.about(name, async () => {
      const box = await this.api.box(name);
      if (box === null) throw box_is_gone();
      const login = await read_login(this.api);
      const now = Math.floor(Date.now() / 1000);
      const login_ends = login.expires_at ? Math.floor(Date.parse(login.expires_at) / 1000) : null;
      // Fly cuts the link when this key or the login above it ends, and it does not say the earlier one.
      const ttl = Math.min(
        LONGEST_LINK_SECONDS,
        login.max_child_ttl,
        login_ends === null ? Infinity : login_ends - now,
      );
      const { token } = (await this.api.request('POST', '/tokens', {
        description: `Link to ${name}`,
        ttl,
        sprites: { [name]: ['proxy'] },
      })) as { token: string };
      const link = (box.url as string).replace(/^http/, 'ws');
      return { stream: await open_link(link, token), ends_at: now + ttl };
    });
  }
  async remove(name: string): Promise<void> {
    await this.api
      .about(name, () => this.api.request('DELETE', box_path(name)))
      .catch((error: unknown) => {
        if (!(error instanceof BoxRefusal && error.kind === 'gone')) throw error;
      });
  }
  async list(): Promise<string[]> {
    const names: string[] = [];
    let next: string | null = null;
    do {
      const query = new URLSearchParams({ max_results: '500' });
      if (next) query.set('continuation_token', next);
      const page = (await this.api.request('GET', `/sprites?${query}`)) as {
        sprites: Array<{ name: string; status?: string }>;
        next_continuation_token: string | null;
      };
      names.push(...page.sprites.filter((box) => box.status !== 'deleting').map((box) => box.name));
      next = page.next_continuation_token;
    } while (next);
    return names;
  }
}

async function open_link(address: string, key: string): Promise<Duplex> {
  const ignore = (): void => undefined;
  for (let left = LINK_TRIES - 1; ; left -= 1) {
    let stream: Duplex;
    try {
      await open_socket(address, key, (socket) => {
        stream = createWebSocketStream(socket);
        stream.on('error', ignore);
      });
      stream!.off('error', ignore);
      return stream!;
    } catch (error) {
      if (!(error instanceof BoxRefusal) || !['busy', 'login_ended'].includes(error.kind))
        throw error;
      // Fly answered a moment ago and gave this key. So this is about the program, not about Fly.
      if (left === 0)
        throw new BoxRefusal(
          'other',
          'The cloud computer runs, but its link program does not answer.',
          null,
          { cause: error },
        );
    }
    await delay(LINK_TRY_MILLISECONDS);
  }
}
