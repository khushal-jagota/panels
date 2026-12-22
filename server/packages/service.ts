import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import {
  backend_is_ready,
  discover_model,
  require_usable_model,
} from '../conversation/backend_state.ts';
import { require_conversation_backend_key } from '../conversation/contracts.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { ownerRoot, writeText } from '../files/managed_files.ts';
import { create_manager, read_launch_defaults, update_manager } from '../managers/data.ts';
import type { Manager } from '../managers/contracts.ts';
import { write_first_message } from '../needs/data.ts';
import { createProject, listProjects, resolveProject } from '../projects/data/index.ts';
import type { Project } from '../projects/contracts.ts';
import { read_skill_source_rows } from '../skills/data.ts';
import { save_worker_type_definition } from '../worker_settings/service.ts';
import { RETIRED_WORKER_TYPES, type WorkerTypeDefinition } from '../worker_types/contracts.ts';
import {
  definition_from_json,
  definition_to_json,
  read_definitions,
} from '../worker_types/store.ts';
import { packages_here, prepare_publish, record_added_package, record_published } from './data.ts';
import { publish_to_list, read_list, read_listed } from './list_client.ts';
import { first_message, home_files } from './logic/home.ts';
import { fit_names, type HomeNames } from './logic/names.ts';
import { parse_package } from './logic/package.ts';
import { package_summary } from './logic/summary.ts';
import { OFFICIAL_PACKAGES } from './official.ts';
import type {
  ListedPackage,
  Package,
  PackageListResponse,
  PackageResponse,
  PackageWorkerType,
} from './contracts.ts';

const FIRST_PROJECT_NAME = 'My work';

/** The official packages come from this release, so they are here without the list service. */
export async function list_packages(services: AreaServices): Promise<PackageListResponse> {
  const official: ListedPackage[] = OFFICIAL_PACKAGES.map(({ id, package: value }) => ({
    id,
    official: true,
    ...package_summary(value)!,
  }));
  let listed: ListedPackage[] = [];
  let list_error: string | null = null;
  try {
    listed = await read_list(services.config.package_list_url);
  } catch (error) {
    if (!(error instanceof PlannerError)) throw error;
    list_error = error.message;
  }
  const ids = new Set(official.map((entry) => entry.id));
  const here = services.database.read(packages_here);
  return {
    packages: [...official, ...listed.filter((entry) => !ids.has(entry.id))].map((entry) => ({
      ...entry,
      ...here(entry.id),
    })),
    list_error,
  };
}
export async function read_package(services: AreaServices, id: string): Promise<PackageResponse> {
  const shipped = OFFICIAL_PACKAGES.find((entry) => entry.id === id);
  const found = shipped
    ? { official: true, package: shipped.package }
    : await read_listed(services.config.package_list_url, id);
  return {
    id,
    official: found.official,
    package: parse_package(found.package),
    ...services.database.read(packages_here)(id),
  };
}

const as_definition = (record: PackageWorkerType): WorkerTypeDefinition =>
  definition_from_json(JSON.stringify(record));
function home_names(sql: ReadSql): HomeNames {
  const types = read_definitions(sql).map(
    (type) => JSON.parse(definition_to_json(type)) as PackageWorkerType,
  );
  return {
    types: new Map(types.map((type) => [type.worker_type, type])),
    taken_types: new Set([...types.map((type) => type.worker_type), ...RETIRED_WORKER_TYPES]),
    taken_skills: new Set(read_skill_source_rows(sql).map((row) => row.skill_name.toLowerCase())),
  };
}
/** Keep the suggested model if this home can run it. */
async function with_usable_model(
  database: Database,
  definition: WorkerTypeDefinition,
): Promise<WorkerTypeDefinition> {
  const profile = definition.worker_profile;
  try {
    const backend = require_conversation_backend_key(profile.default_backend);
    await discover_model(database, HOME_MACHINE_ID, backend, profile.default_model);
    const usable = database.read((sql) => {
      require_usable_model(sql, backend, profile.default_model, HOME_MACHINE_ID);
      return backend_is_ready(sql, HOME_MACHINE_ID, backend);
    });
    if (usable) return definition;
  } catch (error) {
    if (!(error instanceof PlannerError)) throw error;
  }
  return database.read((sql) => {
    const own = read_launch_defaults(sql);
    // The save refuses these too. Here nothing is saved yet.
    require_conversation_backend_key(own.employee_backend);
    require_usable_model(sql, own.employee_backend, own.employee_launch_model, HOME_MACHINE_ID);
    return {
      ...definition,
      worker_profile: {
        ...profile,
        default_backend: own.employee_backend,
        default_model: own.employee_launch_model,
        default_reasoning_effort: own.employee_launch_reasoning_effort,
      },
    };
  });
}
/** Add asks no question, so without a choice the Manager joins the oldest project. */
function project_for(
  tx: TransactionSql,
  project: { id: string | null; name: string | null },
  now: number,
): Project {
  const [oldest] = listProjects(tx).sort((a, b) => a.created_at - b.created_at);
  return (
    resolveProject(tx, project.id, project.name) ??
    oldest ??
    createProject(tx, { name: FIRST_PROJECT_NAME, summary: '' }, now)
  );
}
/** One Add at a time, because each one looks for free names and then saves them. */
let last_add: Promise<unknown> = Promise.resolve();
export function add_package(...input: Parameters<typeof add_one>): ReturnType<typeof add_one> {
  const added = last_add.then(() => add_one(...input));
  last_add = added.catch(() => undefined);
  return added;
}
/**
 * Everything that can refuse the package runs before the first save. The Manager, its files and its
 * first message then come together or not at all, so a second Add starts clean.
 */
async function add_one(
  services: AreaServices,
  id: string,
  project: { id: string | null; name: string | null },
): Promise<{ manager: Manager; worker_types: string[] }> {
  const { database, clock, config } = services;
  const { package: source, added_manager_id } = await read_package(services, id);
  if (added_manager_id !== null)
    throw new PlannerError('validation', 'You already have the Manager of this package.', {
      manager_id: added_manager_id,
    });
  const { fitted, reused } = database.read((sql) => {
    resolveProject(sql, project.id, project.name);
    return fit_names(source, home_names(sql));
  });
  const definitions = await Promise.all(
    fitted.ticket_types
      .filter((type) => !reused.has(type.definition.worker_type))
      .map(async ({ line, definition }) => ({
        line,
        definition: await with_usable_model(database, as_definition(definition)),
      })),
  );
  for (const { line, definition } of definitions)
    save_worker_type_definition(
      database,
      definition,
      { description: line },
      { now: clock.nowUnix(), database_parent: dirname(resolve(config.db_path)) },
    );
  const manager = database.write((tx) => {
    const now = clock.nowUnix();
    const created = create_manager(tx, {
      title: fitted.title,
      goal: fitted.goal,
      project_id: project_for(tx, project, now).id,
      clock,
    });
    record_added_package(tx, created.id, id);
    write_first_message(tx, created.id, first_message(fitted), now);
    const home = ownerRoot(config.db_path, 'manager', created.id, true)!;
    try {
      for (const file of home_files(fitted)) writeText(home, file.path, file.text, 'Manager');
    } catch (error) {
      rmSync(home, { recursive: true, force: true });
      throw error;
    }
    return update_manager(tx, created.id, {
      edits: {},
      clock,
      avatar: fitted.avatar,
      colour: fitted.colour,
    });
  });
  return {
    manager,
    worker_types: fitted.ticket_types.map((type) => type.definition.worker_type),
  };
}
/** Send out exactly the draft that the User read. */
export async function publish_package(
  services: AreaServices,
  manager_id: string,
  revision: unknown,
): Promise<void> {
  const { database, clock, config } = services;
  const {
    id,
    key,
    package: draft,
  } = database.write((tx) => prepare_publish(tx, manager_id, revision));
  await publish_to_list(config.package_list_url, id, key, parse_package(draft));
  database.write((tx) => record_published(tx, manager_id, revision as number, clock.nowUnix()));
}
