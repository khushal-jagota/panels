import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, vi } from 'vitest';
import type { AgentSignInMaterial } from '../contracts.ts';
import { MachineSignIns } from './index.ts';

// Risk: an agent fails because the home is away for a short time, gets a secret that ended in a
// sleep or ends in a moment, or stays signed out after a person signed in again.
test('an agent gets its secret by a command, which waits for the home', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sign-in-'));
  let asked = 0;
  let home: () => AgentSignInMaterial = () => {
    throw new Error('The home is away.');
  };
  const options = {
    folder,
    retry_ms: 20,
    ask: async () => {
      asked++;
      return home();
    },
  };
  const machine = new MachineSignIns(options);
  try {
    expect(machine.for_agent('agent')).toBeUndefined();
    machine.use(true);
    // After a restart the machine still knows it, before the home answers.
    expect(new MachineSignIns(options).for_agent('agent')).toBeDefined();
    await machine.start();
    const agent = machine.for_agent('agent')!;
    const print = async () => (await promisify(execFile)(agent.command, [...agent.args])).stdout;

    const waiting = print();
    await expect.poll(() => asked, { timeout: 20_000 }).toBeGreaterThan(1);
    expect(agent.state).toBe('unknown');
    // It ends before the agent stops to use it, so the agent waits for the next one.
    home = () => ({ secret: 'short', ends_in_ms: 119_000, renew_in_ms: 0 });
    await expect.poll(() => machine.secrets(), { timeout: 20_000 }).toEqual(['short']);
    home = () => ({ secret: 'first', ends_in_ms: 3_600_000, renew_in_ms: 0 });
    expect(await waiting).toBe('first');

    home = () => ({ secret: 'second', ends_in_ms: 3_600_000, renew_in_ms: 0 });
    expect(await agent.secret()).toBe('first');
    // After a sleep the time of day can be late, so the first one still looks good.
    const awake = performance.now.bind(performance);
    let later = 30_000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => awake() + later);
    expect(await agent.secret()).toBe('second');
    // The home is away. The second one is good until shortly before its end.
    home = () => {
      throw new Error('The home is away.');
    };
    later = 60_000;
    expect(await agent.secret()).toBe('second');
    clock.mockRestore();
    expect(await agent.check()).toBe('signed_in');

    home = () => {
      throw Object.assign(new Error('Sign in again.'), { code: 'agent_sign_in_needed' });
    };
    vi.spyOn(performance, 'now').mockImplementation(() => awake() + 90_000);
    await expect(print()).rejects.toMatchObject({ code: 1, stdout: '' });
    expect(agent.state).toBe('signed_out');
    home = () => ({ secret: 'third', ends_in_ms: null, renew_in_ms: null });
    expect(await print()).toBe('third');
    expect(await agent.secret()).toBe('third');
    expect(agent.state).toBe('signed_in');
    expect((await readdir(folder)).sort()).toEqual(['sign-in.sock', 'uses-home-sign-ins']);
  } finally {
    vi.restoreAllMocks();
    await machine.stop();
    await rm(folder, { recursive: true });
  }
});
