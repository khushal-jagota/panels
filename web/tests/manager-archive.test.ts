// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { archiveFailures, archiveManager, leavingManagers } from '../src/lib/managers/archive.svelte';

vi.mock('../src/lib/changeStream', () => ({ reconcileResources: () => Promise.resolve() }));

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe('archiving a Manager', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    location.hash = '#/workspace/manager/m_1';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    leavingManagers.clear();
    archiveFailures.clear();
  });

  async function archive(write: () => Response, archivedAtLook: number) {
    let looks = 0;
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method === 'POST' && path.endsWith('/archive')) return write();
      if (path.startsWith('/api/managers?')) return answer(200, { archived_at: ++looks >= archivedAtLook ? 1 : null });
      return answer(200, {});
    }));
    const done = archiveManager('m_1');
    expect(leavingManagers.has('m_1')).toBe(true);
    await vi.runAllTimersAsync();
    await done;
  }

  it('brings a refused Manager and its page back with the reason', async () => {
    await archive(() => answer(400, { error: { code: 'validation', message: 'A Worker is damaged.' } }), Infinity);
    expect(leavingManagers.has('m_1')).toBe(false);
    expect(archiveFailures.get('m_1')?.message).toBe('A Worker is damaged.');
    expect(location.hash).toBe('#/workspace/manager/m_1');
  });

  it('says nothing when the answer is lost and the archive happens later', async () => {
    await archive(() => { throw new TypeError('connection lost'); }, 3);
    expect(leavingManagers.has('m_1')).toBe(true);
    expect(archiveFailures.size).toBe(0);
  });
});
