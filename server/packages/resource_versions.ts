import type { Config } from '../core/config.ts';
import type { FastifyRequest } from 'fastify';
import { admitCommand } from '../core/authority/intake.ts';
import { requestContext } from '../core/authority/identity.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { content_snapshot } from '../resource_versions/content.ts';
import type { ResourceProvider, ResourceSnapshot } from '../resource_versions/contracts.ts';
import { read_manager_package } from './data.ts';

export class ManagerPackageResources implements ResourceProvider {
  private readonly config: Config;
  constructor(config: Config) {
    this.config = config;
  }
  capture(sql: ReadSql, request: FastifyRequest, key: string): ResourceSnapshot | null {
    const match = /^\/api\/managers\/([^/?]+)\/package$/.exec(key);
    if (!match) return null;
    const item_id = decodeURIComponent(match[1]!);
    admitCommand(sql, requestContext(request, sql).principal, 'GET', key, { item_id }, {});
    return content_snapshot(read_manager_package(sql, item_id, this.config));
  }
}
