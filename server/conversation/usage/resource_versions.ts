import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { ReadSql } from '../../core/database/contracts.ts';
import { list_machines } from '../../machines/data.ts';
import type { ResourceProvider, ResourceSnapshot } from '../../resource_versions/contracts.ts';
import { recorded_window_id, type RecordedUsageWindows } from './recorded_windows.ts';

const RECORDED_USAGE_PATH = '/api/conversation/usage/recorded?';
/**
 * The merged usage of one window as a revisioned body. The revision moves when a machine starts
 * or ends its read, so a screen reads again then. Neither read starts a scan.
 */
export class RecordedUsageResources implements ResourceProvider {
  private readonly windows: RecordedUsageWindows;
  constructor(windows: RecordedUsageWindows) {
    this.windows = windows;
  }
  capture(sql: ReadSql, _request: FastifyRequest, key: string): ResourceSnapshot | null {
    if (!key.startsWith(RECORDED_USAGE_PATH)) return null;
    const window_id = recorded_window_id(key.slice(RECORDED_USAGE_PATH.length));
    const held = this.windows.revision(window_id);
    if (held === null) return null;
    const machines = list_machines(sql);
    const revision = createHash('sha256')
      .update(JSON.stringify([held, machines.map(({ machine_id, name }) => [machine_id, name])]))
      .digest('hex');
    return { revision, read: () => this.windows.view(window_id, machines) };
  }
}
