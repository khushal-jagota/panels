import { describe, expect, test } from 'vitest';
import { DEFAULT_METRICS_CONFIG } from '../configuration.ts';
import type { CollectorDependencies } from './contracts.ts';
import { LinuxCollector } from './linux.ts';

function make_stat(pid: number, name: string, start_ticks = 1000): string {
  // Fields after "(name) ":
  // 0:state 1:ppid ... 11:utime 12:stime ... 19:starttime ... 21:rss
  const fields = new Array<string>(24).fill('0');
  fields[0] = 'S';
  fields[1] = '1';
  fields[11] = '10';
  fields[12] = '5';
  fields[19] = String(start_ticks);
  fields[21] = '256';
  return `${pid} (${name}) ${fields.join(' ')}\n`;
}

function create_mock_collector(files: Record<string, string | Error>, pids: string[]) {
  const reads: string[] = [];
  let in_flight = 0;
  let max_in_flight = 0;

  const deps: CollectorDependencies = {
    read_text: async (path: string) => {
      reads.push(path);
      in_flight++;
      if (in_flight > max_in_flight) max_in_flight = in_flight;
      await Promise.resolve();
      in_flight--;
      const entry = files[path];
      if (entry instanceof Error) throw entry;
      if (typeof entry === 'string') return entry;
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
    },
    directory: async (path: string) => {
      if (path === '/proc') return [...pids, 'stat', 'meminfo'];
      if (path === '/sys/block') return [];
      return [];
    },
    exists: async () => false,
    inode: async () => 1n,
    wall_clock: () => 1_800_000_000,
    monotonic: () => 100,
    clock_ticks: () => 100,
    page_size: () => 4096,
    statvfs: () => ({ blocks: 100, available: 50, fragment_size: 4096 }),
    service_query: async () => '',
    tailscale_query: async () => '{}',
  };

  const collector = new LinuxCollector(
    DEFAULT_METRICS_CONFIG,
    { proc_root: '/proc', sys_root: '/sys', cgroup_root: '/sys/fs/cgroup' },
    deps,
  );
  return { collector, reads, get_max_in_flight: () => max_in_flight };
}

function base_host_files(): Record<string, string | Error> {
  return {
    '/proc/sys/kernel/random/boot_id': 'boot-test-1\n',
    '/proc/stat': 'cpu  10 0 10 100 0 0 0 0\ncpu0 10 0 10 100 0 0 0 0\n',
    '/proc/meminfo': 'MemTotal: 1024 kB\nMemAvailable: 512 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n',
    '/proc/loadavg': '0.10 0.20 0.30 1/100 100\n',
    '/proc/uptime': '1000.00 900.00\n',
    '/proc/diskstats': '',
    '/proc/net/dev': 'Inter-|\n face |\n',
  };
}

describe('LinuxCollector.processes optimization', () => {
  test('reads /proc/<pid>/io for all UIDs, drops reused PIDs via 2nd stat check, and summarizes permission errors', async () => {
    const my_uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
    const other_uid = my_uid === 0 ? 1000 : my_uid + 1;
    let pid50_stat_reads = 0;

    const files: Record<string, string | Error> = {
      ...base_host_files(),
      // PID 10: owned by current user -> io read succeeds
      '/proc/10/stat': make_stat(10, 'owned-proc', 100),
      '/proc/10/status': `Name:\towned-proc\nUid:\t${my_uid}\t${my_uid}\t${my_uid}\t${my_uid}\n`,
      '/proc/10/io': 'read_bytes: 4096\nwrite_bytes: 8192\n',
      '/proc/10/cgroup': '0::/user.slice/app.service\n',
      // PID 20: owned by another user with readable io -> io must still be attempted and kept
      '/proc/20/stat': make_stat(20, 'other-readable', 200),
      '/proc/20/status': `Name:\tother-readable\nUid:\t${other_uid}\t${other_uid}\t${other_uid}\t${other_uid}\n`,
      '/proc/20/io': 'read_bytes: 1024\nwrite_bytes: 2048\n',
      '/proc/20/cgroup': '0::/system.slice/other.service\n',
      // PID 30: owned by another user with EACCES -> io attempted, error summarized
      '/proc/30/stat': make_stat(30, 'other-denied', 300),
      '/proc/30/status': `Name:\tother-denied\nUid:\t${other_uid}\t${other_uid}\t${other_uid}\t${other_uid}\n`,
      '/proc/30/io': Object.assign(new Error('EACCES'), { code: 'EACCES' }),
      '/proc/30/cgroup': '0::/system.slice/other.service\n',
      // PID 40: exited process (stat ENOENT) -> non-permission error preserved
      '/proc/40/stat': Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
      // PID 50: PID reused between 1st and 2nd stat read -> must be dropped
      '/proc/50/status': `Name:\treused\nUid:\t${my_uid}\t${my_uid}\n`,
      '/proc/50/io': 'read_bytes: 1\nwrite_bytes: 2\n',
      '/proc/50/cgroup': '0::/user.slice/reused.service\n',
    };

    const reads: string[] = [];
    const deps: CollectorDependencies = {
      read_text: async (path: string) => {
        reads.push(path);
        if (path === '/proc/50/stat') {
          pid50_stat_reads += 1;
          return make_stat(50, 'reused', pid50_stat_reads === 1 ? 500 : 999);
        }
        const entry = files[path];
        if (entry instanceof Error) throw entry;
        if (typeof entry === 'string') return entry;
        throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      },
      directory: async (path: string) => (path === '/proc' ? ['30', '10', '50', '40', '20'] : []),
      exists: async () => false,
      inode: async () => 1n,
      wall_clock: () => 1_800_000_000,
      monotonic: () => 100,
      clock_ticks: () => 100,
      page_size: () => 4096,
      statvfs: () => ({ blocks: 100, available: 50, fragment_size: 4096 }),
      service_query: async () => '',
      tailscale_query: async () => '{}',
    };
    const collector = new LinuxCollector(
      DEFAULT_METRICS_CONFIG,
      { proc_root: '/proc', sys_root: '/sys', cgroup_root: '/sys/fs/cgroup' },
      deps,
    );
    const sample = await collector.collect({ include_slow: false });

    expect(sample.processes.map((p) => p.identity.pid)).toEqual([10, 20, 30]);
    expect(sample.process_count).toBe(5);
    expect(sample.process_availability).toBe('partial');

    // Second stat read verifies start_ticks for every surviving PID and drops reused PID 50
    expect(reads.filter((p) => p === '/proc/10/stat')).toHaveLength(2);
    expect(reads.filter((p) => p === '/proc/50/stat')).toHaveLength(2);

    // IO is always attempted for other-UID processes too
    expect(reads).toContain('/proc/20/io');
    expect(reads).toContain('/proc/30/io');
    expect(sample.processes[1]!.metrics.read_bytes_per_second?.reason).toBe(
      'baseline unavailable or identity changed',
    );
    expect(sample.processes[2]!.metrics.read_bytes_per_second?.reason).toBe('EACCES');

    expect(sample.process_reason).toBe(
      'PID 40 exited or stat unavailable; PID 50 exited or stat unavailable; 1 process missing io permissions',
    );
  });

  test('processes >32 PIDs in bounded concurrent batches while preserving sorted PID order', async () => {
    const my_uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
    const files: Record<string, string | Error> = { ...base_host_files() };
    const pids: string[] = [];
    for (let pid = 1; pid <= 70; pid++) {
      pids.push(String(pid));
      files[`/proc/${pid}/stat`] = make_stat(pid, `proc-${pid}`, pid * 10);
      files[`/proc/${pid}/status`] = `Name:\tproc-${pid}\nUid:\t${my_uid}\t${my_uid}\n`;
      files[`/proc/${pid}/io`] = 'read_bytes: 100\nwrite_bytes: 200\n';
      files[`/proc/${pid}/cgroup`] = '0::/user.slice/worker.service\n';
    }

    const { collector, get_max_in_flight } = create_mock_collector(files, [...pids].reverse());
    const sample = await collector.collect({ include_slow: false });

    expect(sample.processes).toHaveLength(70);
    expect(sample.processes.map((p) => p.identity.pid)).toEqual(pids.map(Number));
    expect(sample.process_availability).toBe('available');
    expect(sample.process_reason).toBeNull();
    // Bounded concurrency: 32 PIDs * 4 concurrent files (stat, status, io, cgroup) = 128 max in-flight
    expect(get_max_in_flight()).toBeGreaterThan(4);
    expect(get_max_in_flight()).toBeLessThanOrEqual(128);
  });
});
