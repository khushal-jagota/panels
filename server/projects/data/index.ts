import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import koffi from 'koffi';
import { PlannerError } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { CreateProjectBody, Project, UpdateProjectBody } from '../contracts.ts';
import { projectIdForName, resolveProjectRepository } from '../logic/index.ts';
import { read_project_repositories, write_main_repository } from './repositories.ts';

const libc = koffi.load(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
const passwordEntry = koffi.struct('CatalogPasswordEntry', {
  pw_name: 'str',
  pw_passwd: 'str',
  pw_uid: 'uint',
  pw_gid: 'uint',
  ...(process.platform === 'darwin' ? { pw_change: 'long', pw_class: 'str' } : {}),
  pw_gecos: 'str',
  pw_dir: 'str',
  pw_shell: 'str',
});
const getPasswordEntry = libc.func('getpwnam', 'void *', ['str']);
function accountHome(name: string): string | undefined {
  const pointer = getPasswordEntry(name);
  return pointer === null
    ? undefined
    : (koffi.decode(pointer, passwordEntry) as { pw_dir: string }).pw_dir;
}

/**
 * Hash ids and names so a rename changes the revision even within the same second.
 */
export function projectsRevision(sql: ReadSql): string {
  const digest = createHash('sha256');
  for (const row of sql.all<{ id: string; name: string }>(
    `SELECT id, name FROM projects ORDER BY id`,
  ))
    digest.update(`${row.id}\u0000${row.name}\u0000`);
  return digest.digest('hex').slice(0, 16);
}
type ProjectRow = Omit<Project, 'repository_url' | 'default_branch' | 'repositories'>;
function with_repositories(sql: ReadSql, project: ProjectRow): Project {
  const repositories = read_project_repositories(sql, project.id);
  const main = repositories.find(({ ticket_use }) => ticket_use === 'main');
  return {
    ...project,
    repository_url: main?.repository_url ?? null,
    default_branch: main?.default_branch ?? null,
    repositories,
  };
}
export function listProjects(sql: ReadSql): Project[] {
  return sql
    .all<ProjectRow>(`SELECT * FROM projects ORDER BY lower(name), id`)
    .map((project) => with_repositories(sql, project));
}
export function readProject(sql: ReadSql, id: string): Project {
  const project = sql.get<ProjectRow>(`SELECT * FROM projects WHERE id = ?`, [id]);
  if (!project) throw new PlannerError('validation', 'invalid project_id', { project_id: id });
  return with_repositories(sql, project);
}
export function resolveProject(
  sql: ReadSql,
  project_id: string | null,
  project: string | null,
): Project | null {
  const byId = project_id === null ? null : readProject(sql, project_id);
  let byName: Project | null = null;
  if (project !== null) {
    const found = sql.get<{ id: string }>(`SELECT id FROM projects WHERE name = ? COLLATE NOCASE`, [
      project.trim(),
    ]);
    if (!found) throw new PlannerError('validation', 'invalid project', { project });
    byName = readProject(sql, found.id);
  }
  if (byId && byName && byId.id !== byName.id)
    throw new PlannerError('validation', 'project_id and project do not match', {
      project_id,
      project,
    });
  const result = byId ?? byName;
  return result;
}

function normalizeFolderPath(raw: string | null): string | null {
  if (raw === null) return null;
  let value = raw;
  if (value.startsWith('~')) {
    const slash = value.indexOf('/');
    const name = value.slice(1, slash === -1 ? undefined : slash);
    let home: string | undefined;
    if (!name) home = process.env.HOME ?? homedir();
    else home = accountHome(name);
    if (!home) throw new PlannerError('validation', 'folder_path must be absolute or start with ~');
    value = home + (slash === -1 ? '' : value.slice(slash));
  }
  if (!value.startsWith('/'))
    throw new PlannerError('validation', 'folder_path must be absolute or start with ~');
  const prefix = value.startsWith('//') && !value.startsWith('///') ? '//' : '/';
  return (
    prefix +
    value
      .split('/')
      .filter((part) => part !== '' && part !== '.')
      .join('/')
  );
}
export function createProject(tx: TransactionSql, body: CreateProjectBody, now: number): Project {
  const name = body.name.trim(),
    summary = body.summary.trim(),
    folder_path = normalizeFolderPath(body.folder_path ?? null),
    { repository_url, default_branch } = resolveProjectRepository(
      { repository_url: null, default_branch: null },
      { repository_url: body.repository_url ?? null, default_branch: body.default_branch ?? null },
    );
  if (!name) throw new PlannerError('validation', 'project name is required');
  if (tx.get('SELECT 1 FROM projects WHERE name = ? COLLATE NOCASE', [name]))
    throw new PlannerError('validation', 'project already exists', { name });
  const base = projectIdForName(name);
  let id = base,
    suffix = 2;
  while (tx.get('SELECT 1 FROM projects WHERE id = ?', [id])) id = `${base}_${suffix++}`;
  tx.run(
    'INSERT INTO projects (id, name, summary, folder_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, name, summary, folder_path, now, now],
  );
  write_main_repository(
    tx,
    id,
    { repository_url, default_branch, github_account_id: body.github_account_id },
    now,
  );
  return readProject(tx, id);
}
export function updateProject(
  tx: TransactionSql,
  id: string,
  body: UpdateProjectBody,
  now: number,
): Project {
  const updates: Record<string, string | number | null> = {};

  if (body.name !== undefined) {
    const name = body.name.trim();
    if (!name) throw new PlannerError('validation', 'project name is required');
    updates.name = name;
  }
  if (body.summary !== undefined) updates.summary = body.summary.trim();
  if (body.folder_path !== undefined) updates.folder_path = normalizeFolderPath(body.folder_path);
  const current = readProject(tx, id);
  const changes_repository = body.repository_url !== undefined || body.default_branch !== undefined;
  if (!Object.keys(updates).length && !changes_repository)
    throw new PlannerError('validation', 'no project fields to update');
  if (changes_repository)
    write_main_repository(
      tx,
      id,
      {
        ...resolveProjectRepository(current, body),
        ...(body.repository_url ? { github_account_id: body.github_account_id } : {}),
      },
      now,
    );
  if ('name' in updates) {
    const existing = tx.get<{ id: string }>(
      'SELECT id FROM projects WHERE name = ? COLLATE NOCASE',
      [updates.name],
    );
    if (existing && existing.id !== id)
      throw new PlannerError('validation', 'project already exists', { name: updates.name });
  }
  tx.run(
    `UPDATE projects SET ${[...Object.keys(updates), 'updated_at']
      .map((key) => `${key} = ?`)
      .join(', ')} WHERE id = ?`,
    [...Object.values(updates), now, id],
  );
  return readProject(tx, id);
}
