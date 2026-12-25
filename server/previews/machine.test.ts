import { expect, test, vi } from 'vitest';
import net from 'node:net';
import { Duplex, PassThrough } from 'node:stream';
import { realpath } from 'node:fs/promises';
import { Deferred } from '../core/deferred.ts';
import type { MachineHttpClient } from '../executor/machine/transport/http.ts';
import {
  PreviewError,
  PreviewListenerLost,
  type ProcessIdentity,
  type ProcessInspector,
} from './contracts.ts';
import type { MachineRelay } from '../executor/relay.ts';
import { CHANNEL_RETURN_SECONDS } from './config.ts';
import { MachinePreviews } from './machine.ts';

interface Entry {
  ticket_id: string;
  ended: boolean;
  generation: string;
  worktree: string;
  process: ProcessIdentity;
  relay?: MachineRelay;
  restart_deadline?: number;
  return_deadline?: number;
}
interface Access {
  prepared: Map<string, Entry>;
  inspector: ProcessInspector;
  sockets: Set<net.Socket>;
  connect(entry: Entry, stream: Duplex): Promise<void>;
}

async function prepared_preview() {
  const owner = new MachinePreviews({} as MachineHttpClient, process.cwd());
  const access = owner as unknown as Access;
  const worktree = await realpath(process.cwd());
  const close_preview = vi.fn();
  const entry: Entry = {
    ticket_id: 'ticket',
    ended: false,
    generation: 'generation',
    worktree,
    process: { boot_id: 'boot', pid: 1, start_ticks: 1, listener_inode: 1, port: 1234, worktree },
    relay: { close: close_preview } as unknown as MachineRelay,
  };
  access.prepared.set(entry.ticket_id, entry);
  return { owner, access, entry, close_preview };
}

test('a browser close during admission retires only its connection and permits the next connection', async () => {
  const began = performance.now();
  const { owner, access, entry, close_preview } = await prepared_preview();
  const sockets: FakeSocket[] = [];
  let auto_connect = true;
  let connection_entered = new Deferred<void>();
  class FakeSocket extends Duplex {
    localPort = 12345;
    connect(): this {
      connection_entered.resolve();
      if (auto_connect) queueMicrotask(() => this.emit('connect'));
      return this;
    }
    setNoDelay(): this {
      return this;
    }
    override _read(): void {}
    override _write(_chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
      done();
    }
  }
  const constructor = vi.spyOn(net, 'Socket').mockImplementation(function () {
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket as unknown as net.Socket;
  });
  const check = vi.spyOn(access.inspector, 'check').mockResolvedValue();
  const proof = vi.spyOn(access.inspector, 'connected').mockResolvedValue();
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  try {
    for (const phase of [
      'initial inspection',
      'TCP connect',
      'connection proof',
      'final inspection',
    ]) {
      connection_entered = new Deferred<void>();
      const entered = new Deferred<void>(),
        release = new Deferred<void>();
      check.mockReset().mockResolvedValue();
      proof.mockReset().mockResolvedValue();
      auto_connect = phase !== 'TCP connect';
      if (phase === 'initial inspection')
        check.mockImplementationOnce(async () => {
          entered.resolve();
          await release.promise;
        });
      if (phase === 'connection proof')
        proof.mockImplementationOnce(async () => {
          entered.resolve();
          await release.promise;
        });
      if (phase === 'final inspection')
        check.mockResolvedValueOnce().mockImplementationOnce(async () => {
          entered.resolve();
          await release.promise;
        });
      const stream = new PassThrough();
      const pending = access.connect(entry, stream);
      const refused = expect(pending).rejects.toThrow('Preview connection ended.');
      await (phase === 'TCP connect' ? connection_entered.promise : entered.promise);
      stream.destroy();
      release.resolve();
      await refused;
      await flush();
      expect(access.sockets.size, phase).toBe(0);
      expect(
        sockets.every((socket) => socket.destroyed),
        phase,
      ).toBe(true);
      expect(entry.ended, phase).toBe(false);
      expect(close_preview, phase).not.toHaveBeenCalled();
    }
    check.mockRejectedValueOnce(new Error('inspection is busy'));
    await expect(access.connect(entry, new PassThrough())).rejects.toThrow('inspection is busy');
    expect(entry.ended).toBe(false);
    expect(close_preview).not.toHaveBeenCalled();

    const previous_identity = entry.process;
    const entered = new Deferred<void>(),
      release = new Deferred<void>();
    auto_connect = true;
    proof.mockImplementationOnce(async () => {
      entered.resolve();
      await release.promise;
    });
    const old_stream = new PassThrough();
    const old_proof = expect(access.connect(entry, old_stream)).rejects.toThrow(
      'The preview listener is being checked.',
    );
    await entered.promise;
    entry.process = { ...previous_identity, pid: 2, listener_inode: 2 };
    release.resolve();
    await old_proof;
    await flush();
    expect(old_stream.destroyed).toBe(true);
    expect(access.sockets.size).toBe(0);

    auto_connect = true;
    check.mockReset().mockResolvedValue();
    proof.mockReset().mockResolvedValue();
    const next = new PassThrough();
    await access.connect(entry, next);
    expect(access.sockets.size).toBe(1);
    next.destroy();
    await flush();
    expect(access.sockets.size).toBe(0);
  } finally {
    await owner.stop();
    constructor.mockRestore();
    check.mockRestore();
    proof.mockRestore();
    console.info(
      'MACHINE_PREVIEW_ADMISSION',
      JSON.stringify({ total_ms: performance.now() - began, new_listeners: 0, new_processes: 0 }),
    );
  }
});

async function lifecycle_fixture() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const { owner, access, entry, close_preview } = await prepared_preview();
  const preview_channel = vi.fn().mockRejectedValue(new Error('403'));
  Object.assign(owner.client, { preview_channel });
  const check = vi.spyOn(access.inspector, 'check').mockResolvedValue();
  const discover = vi.spyOn(access.inspector, 'discover');
  return {
    entry,
    preview_channel,
    close: close_preview,
    check,
    discover,
    async tick(seconds = 1) {
      await vi.advanceTimersByTimeAsync(seconds * 1000);
      await owner.settled();
    },
    async stop() {
      await owner.stop();
      vi.useRealTimers();
    },
  };
}

test('a periodic 503 keeps the relay, but a definite 410 ends it with its reason', async () => {
  const { close, check, discover, tick, stop } = await lifecycle_fixture();
  try {
    check.mockRejectedValueOnce(new PreviewError('Process inspection exceeded its deadline.', 503));
    await tick();
    expect(close).not.toHaveBeenCalled();
    check.mockRejectedValueOnce(
      new PreviewError('Listener cwd is outside the Ticket worktree.', 410),
    );
    await tick();
    expect(close).toHaveBeenCalledExactlyOnceWith('Listener cwd is outside the Ticket worktree.');
    expect(discover).not.toHaveBeenCalled();
  } finally {
    await stop();
  }
});

test('the same relay serves a proven replacement, then ends if no listener passes within 30 seconds', async () => {
  const { entry, close, check, discover, tick, stop } = await lifecycle_fixture();
  try {
    const original = entry.process;
    const replacement = { ...original, pid: 2, listener_inode: 2 };
    const lost = new PreviewListenerLost('The pinned preview listener ended.');
    check.mockRejectedValueOnce(lost);
    discover
      .mockRejectedValueOnce(new PreviewError('Listener cwd is outside the Ticket worktree.', 410))
      .mockResolvedValueOnce(replacement)
      .mockRejectedValue(new PreviewError('Listener ownership is missing or shared.'));
    await tick();
    await tick();
    expect(entry.process).toBe(original);
    await tick();
    expect(entry.process).toBe(replacement);
    expect(discover).toHaveBeenCalledWith(original.port, original.worktree);
    expect(close).not.toHaveBeenCalled();

    check.mockRejectedValueOnce(lost);
    await tick();
    await tick(29);
    expect(close).not.toHaveBeenCalled();
    await tick();
    expect(close).toHaveBeenCalledExactlyOnceWith('The app stopped listening on port 1234.');
  } finally {
    await stop();
  }
});

test('after a cut, a preview tries again until its listener is gone or the time is over', async () => {
  for (const listener_gone of [true, false]) {
    const { entry, preview_channel, check, discover, tick, stop } = await lifecycle_fixture();
    try {
      entry.relay = undefined;
      entry.return_deadline = performance.now() + CHANNEL_RETURN_SECONDS * 1000;
      for (let tries = 0; tries < 3; tries++) await tick();
      expect(preview_channel).toHaveBeenCalledTimes(3);
      expect(preview_channel).toHaveBeenLastCalledWith(entry.generation, entry.process.port);
      if (listener_gone) {
        check.mockRejectedValue(new PreviewListenerLost('The pinned preview listener ended.'));
        discover.mockRejectedValue(new PreviewError('Listener ownership is missing or shared.'));
      }
      if (listener_gone) await tick();
      await tick(listener_gone ? 30 : CHANNEL_RETURN_SECONDS - 3);
      await tick();
      expect(entry.ended).toBe(true);
      const tries = preview_channel.mock.calls.length;
      expect(tries).toBeLessThanOrEqual(listener_gone ? 3 : CHANNEL_RETURN_SECONDS);
      await tick();
      expect(preview_channel).toHaveBeenCalledTimes(tries);
    } finally {
      await stop();
    }
  }
});
