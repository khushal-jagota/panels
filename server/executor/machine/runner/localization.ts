import { CHIEF_LABEL } from '../../../shared/identity.ts';
import { find_mode } from '../../../agent_access/modes.ts';
import { BUILT_IN_MANIFESTS } from '../../../drivers/built_in_manifests.ts';
import { parse_backend_instance_id } from '../../../drivers/core/identity.ts';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { platform } from 'node:os';
import { prepare_xcode_compilation_cache } from './xcode_cache.ts';
import { path_is_within } from '../../../core/path_containment.ts';
import { resolve_path_sync } from '../../../core/path_resolution.ts';
import { inspect } from 'node:util';
import { ServerLifecycleError } from '../../../lifecycle/contracts.ts';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import { RECORD_ROOT_ENV } from '../../../worker_supervision/config.ts';
import type { WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import { prepare_workspace } from '../../../ticket_workspaces/filesystem.ts';
import { note_asks_first } from '../../../ticket_workspaces/filesystem/shared.ts';
import {
  ARTIFACTS_DIRECTORY,
  served_ticket_link,
  ticket_artifacts_folder,
  ticket_folder,
} from '../../../files/logic/ticket_folder.ts';
import {
  ConversationRoleMaterials,
  ResolvedConversationStart,
  WorkspacePathPolicy,
} from '../../../conversation/contracts.ts';
import type { ChildReference, StartRun } from '../../wire.generated.ts';
import { safe_component } from '../files.ts';
import {
  EXECUTOR_ROOT_ENV,
  EXECUTOR_CHILD_ID_ENV,
  EXECUTOR_CAPABILITY_ENV,
  EXECUTOR_PROCESS_ENV,
  NATIVE_SKILLS_DIR_ENV,
} from '../configuration.ts';
import type { ExecutorPaths } from '../configuration.ts';
import type { MachineNativeChildrenOptions } from './contracts.ts';
import { prepare_agent_home, write_manager_frame } from '../../../agent_homes/agent_home.ts';
import { child_owner } from './logic/child_owner.ts';
import type { MachineChildOwner } from './logic/child_owner.ts';
const workspace_resolution = { strict: true, require_directory_traversal: true };
const removed_environment = [
  'HOME',
  'USERPROFILE',
  // A driver's home is the machine's own, never the start's.
  ...BUILT_IN_MANIFESTS.flatMap(({ manifest: { home } }) =>
    home ? [home.environment_name, ...(home.extra_environment_names ?? [])] : [],
  ),
  EXECUTOR_ROOT_ENV,
  EXECUTOR_CHILD_ID_ENV,
  EXECUTOR_CAPABILITY_ENV,
  EXECUTOR_PROCESS_ENV,
  'PLAN_TICKET_ARTIFACTS_DIR',
  NATIVE_SKILLS_DIR_ENV,
  'XCODE_XCCONFIG_FILE',
];
function safe_relative(value: string): string {
  if (
    value.includes('\\') ||
    isAbsolute(value) ||
    (value !== '' && value.split('/').some((part) => part === '' || part === '.' || part === '..'))
  )
    throw new Error('unsafe home-relative workspace');
  return value;
}
function within(root: string, path: string): void {
  if (!path_is_within(root, path))
    throw new Error(`${inspect(path)} is not in the subpath of ${inspect(root)}`);
}
async function create_directory(
  options: MachineNativeChildrenOptions,
  path: string,
  create = true,
): Promise<void> {
  const handle = await options.files.open_directory(path, { create });
  try {
    await options.files.close_directory(handle);
  } catch (error) {
    const failure = Object.assign(new ServerLifecycleError('Workspace directory cleanup failed.'), {
      cause: error,
    });
    options.on_failure(failure);
    throw failure;
  }
}
function workspace_failure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.message;
}
async function mapped_workspace(
  input: StartRun,
  options: MachineNativeChildrenOptions,
): Promise<string> {
  const resolved = input.resolved_start;
  try {
    let home = options.workspace_home;
    let workspace: string;
    const subfolder =
      input.workspace_home_relative == null ? null : safe_relative(input.workspace_home_relative);
    if (resolved.workspace_path_policy === WorkspacePathPolicy.executor_default) {
      home = options.paths.workspace;
      await create_directory(options, join(home, subfolder ?? ''));
    }
    if (subfolder !== null) {
      home = resolve_path_sync(home, workspace_resolution);
      workspace = resolve_path_sync(join(home, subfolder), workspace_resolution);
      within(home, workspace);
    } else {
      const path =
        resolved.workspace_path_policy === WorkspacePathPolicy.executor_default
          ? options.paths.workspace
          : resolved.workspace_folder;
      if (!isAbsolute(path))
        throw new Error('workspace needs absolute native path or home mapping');
      workspace = resolve_path_sync(path, workspace_resolution);
    }
    if (!(await stat(workspace)).isDirectory())
      throw new Error('mapped workspace is not a directory');
    if (resolved.workspace_path_policy === WorkspacePathPolicy.executor_default)
      within(resolve_path_sync(options.paths.root, { strict: true }), workspace);
    return workspace;
  } catch (error) {
    if (error instanceof ServerLifecycleError) throw error;
    throw new BackendSpawnFailed(`Workspace unavailable: ${workspace_failure(error)}`);
  }
}
type LocalizationOptions = MachineNativeChildrenOptions &
  Pick<WorkspaceOptions, 'defer_clone' | 'on_fresh_copy' | 'tell_worker'> & {
    readonly on_manager_frame_written?: () => void;
  };
interface LocalizedFolder {
  readonly workspace_folder: string;
  readonly role_text: string;
  readonly ticket_artifacts: string | null;
  readonly managed_ticket_folder: string | null;
}
/** An older home sends `dangerous_mode: false` for a program that always starts with full access. */
const asks_first = ({ asks_first, dangerous_mode, backend_key }: StartRun['resolved_start']) =>
  asks_first === true || (!dangerous_mode && find_mode(backend_key, undefined)?.acts !== 'free');
async function localize_ticket_folder(
  input: StartRun,
  ticket_id: string,
  identity: ReadonlyMap<string, string>,
  options: LocalizationOptions,
  guest?: 'reviewer' | 'subagent',
): Promise<LocalizedFolder> {
  const folder = ticket_folder(options.paths.ticket_folders, safe_component(ticket_id));
  const artifacts = ticket_artifacts_folder(folder);
  const managed = identity.get('PLAN_TICKET_WORKSPACE_MANAGED') === '1';
  let workspace = managed ? folder : await mapped_workspace(input, options);
  try {
    await create_directory(options, folder);
    if (managed) {
      let repository = input.workspace_repository ?? null;
      if (repository === null) {
        if (identity.get('PLAN_TICKET_PROJECT_ID'))
          throw new Error(
            'Home must supply the Project repository configuration before starting a managed Project workspace',
          );
        repository = { repository_url: null, default_branch: null };
      }
      workspace = await prepare_workspace(folder, ticket_id, repository, {
        ...(options.defer_clone ? { defer_clone: options.defer_clone } : {}),
        staff_command: options.staff_command,
        memory_enabled: input.memory_enabled,
        starting_home: input.starting_home,
        on_fresh_copy: options.on_fresh_copy,
        tell_worker: options.tell_worker,
        after_move: input.bring_ticket_files === true,
        checkout_asks_first: asks_first(input.resolved_start),
        git_execution: options.workspace_git,
        mirror_root: join(options.paths.root, 'cache', 'git-mirrors'),
      });
    } else if (asks_first(input.resolved_start)) note_asks_first(folder);
  } catch (error) {
    if (error instanceof ServerLifecycleError) throw error;
    throw new BackendSpawnFailed(`Ticket worktree unavailable: ${workspace_failure(error)}`);
  }
  const link = served_ticket_link(ticket_id, '<relative-path>');
  const open_file = `To open a file that your Brief or a message names, run \`${options.staff_command ? 'staff' : 'panels'} file get <link>\`. `;
  const role_text =
    guest === 'subagent'
      ? `\n\nYou work in the Ticket folder ${folder}, next to the Worker that asked for you. The code is in ${workspace}. ` +
        `Put a file that a person must see under ${artifacts}, and link it as ${link}. ` +
        open_file +
        'Do not create or remove worktrees. Use TMPDIR for files that you can lose.'
      : guest === 'reviewer'
        ? `\n\nThe Ticket folder is ${folder}. The code is in ${workspace}. The artifacts are in ${artifacts}. ` +
          open_file +
          'Read what you want there. The Worker continues in this folder, so change nothing in it. ' +
          'If a check must write files, copy what it needs to TMPDIR first.'
        : managed
          ? `\n\nRegular Staff starts you in the Ticket folder at ${folder}. ` +
            'Regular Staff owns this Ticket workspace. ' +
            `Use the supplied worktree at ${workspace}. ` +
            'Do not create or remove worktrees. Keep dependencies inside it, and use TMPDIR for files that you can lose. ' +
            `Write reviewable artifacts and evidence under ${artifacts}, and link them as ${link}. ` +
            open_file +
            'Follow repository setup instructions. Workers commit, push, open PRs, and merge. ' +
            'Remove your disposable build output after its last use. Keep only rebuildable files in build-cache/. ' +
            'Regular Staff can clear that cache on backlog. Rebuild missing output on resume or reopen. ' +
            'Before Done, check that origin holds your commits. ' +
            'Regular Staff clears all but logs seven days after Done or on deletion.'
          : `\n\nThis existing conversation keeps its original workspace at ${workspace}. ` +
            'Continue the work there, including any unpublished changes. ' +
            `Write reviewable output under ${artifacts}, and link it as ${link}. ` +
            open_file.trimEnd();
  return {
    workspace_folder: managed ? folder : workspace,
    role_text,
    ticket_artifacts: artifacts,
    managed_ticket_folder: managed && guest === undefined ? folder : null,
  };
}
export type Supervisor = Extract<MachineChildOwner, { kind: 'chief' | 'manager' }>;
/** Called under the workspace lock, because a Manager's older folder can get its new owner here. */
export function supervisor_folder(
  paths: ExecutorPaths,
  owner: Supervisor,
  { previous_manager_id, resuming }: { previous_manager_id?: string; resuming: boolean },
): string {
  if (owner.kind === 'chief') return paths.chief_home;
  if (previous_manager_id !== undefined)
    paths.manager_workspaces.handoff(
      paths.managers,
      owner.id,
      previous_manager_id,
      resuming,
      paths.former_manager_root,
    );
  return paths.manager_home(owner.id);
}
async function supervisor_home(
  input: StartRun,
  owner: Supervisor,
  options: LocalizationOptions,
): Promise<string> {
  try {
    const home = supervisor_folder(options.paths, owner, {
      previous_manager_id: input.previous_manager_id,
      resuming: input.vendor_session_cursor != null,
    });
    const new_home =
      owner.kind === 'chief' ||
      options.paths.manager_workspaces.existing_folder(owner.id) === undefined;
    await create_directory(options, home, new_home);
    if (owner.kind === 'manager') await create_directory(options, join(home, ARTIFACTS_DIRECTORY));
    await prepare_agent_home(
      home,
      owner.kind,
      undefined,
      options.staff_command,
      input.memory_enabled,
      input.starting_home,
    );
    if (input.manager_frame !== undefined)
      // The home keeps the frame and sends it with the next start.
      await write_manager_frame(home, input.manager_frame).then(
        options.on_manager_frame_written,
        (error: unknown) => console.warn(`Cannot write what the Manager is for in ${home}`, error),
      );
    return home;
  } catch (error) {
    if (error instanceof ServerLifecycleError) throw error;
    throw new BackendSpawnFailed(
      `${owner.kind === 'chief' ? CHIEF_LABEL : 'Manager'} home unavailable: ${workspace_failure(error)}`,
    );
  }
}
async function child_folder(
  input: StartRun,
  owner: MachineChildOwner,
  identity: ReadonlyMap<string, string>,
  options: LocalizationOptions,
): Promise<LocalizedFolder> {
  const role_text = '';
  switch (owner.kind) {
    case 'ticket':
      return localize_ticket_folder(input, owner.id, identity, options);
    case 'reviewer':
      return localize_ticket_folder(input, owner.ticket_id, identity, options, 'reviewer');
    case 'subagent':
      if (owner.asker.kind === 'ticket')
        return localize_ticket_folder(input, owner.asker.id, identity, options, 'subagent');
      return {
        workspace_folder: supervisor_folder(options.paths, owner.asker, { resuming: true }),
        role_text: `\nThe repositories on this machine are under ${options.workspace_home}.`,
        ticket_artifacts: null,
        managed_ticket_folder: null,
      };
    case 'chief':
    case 'manager':
      return {
        workspace_folder: await supervisor_home(input, owner, options),
        role_text: `\nThe repositories on this machine are under ${options.workspace_home}.`,
        ticket_artifacts: null,
        managed_ticket_folder: null,
      };
    case 'conversation':
      return {
        workspace_folder: await mapped_workspace(input, options),
        role_text,
        ticket_artifacts: null,
        managed_ticket_folder: null,
      };
  }
}
export async function localize_start(
  input: StartRun,
  reference: ChildReference,
  capability: string,
  generation: string,
  options: LocalizationOptions,
): Promise<ResolvedConversationStart> {
  const resolved = input.resolved_start;
  const identity = new Map(resolved.role_materials?.identity_environment_variables ?? []);
  const folder = await child_folder(input, child_owner(resolved), identity, options);
  for (const name of removed_environment) identity.delete(name);
  let role_text = (resolved.role_materials?.role_text ?? '') + folder.role_text;
  if (platform() === 'darwin')
    role_text +=
      '\nIf macOS refuses Desktop, Documents or Downloads, tell the person, and ask them to turn the folder on for Regular Staff Computer in System Settings, under Privacy & Security, Files and Folders. Go on with what you can do without it.';
  if (folder.managed_ticket_folder !== null && platform() === 'darwin') {
    role_text +=
      `\nFor a disposable simulator, use \`${options.staff_command ? 'staff' : 'panels'} simulator clone <SOURCE_UDID>\`. Record the exact UDID of every simulator you create, including direct simctl devices. ` +
      'After last use, shut down and delete each by UDID. Never select by name or delete the source device. ' +
      `If a Manager requests a handoff, keep that device active. For a Regular Staff clone, first run \`${options.staff_command ? 'staff' : 'panels'} simulator handoff <UDID>\` and check that it succeeds. ` +
      'Pass its UDID and deletion duty to the next Worker. Delete any device you receive after last use.';
    identity.set(
      'XCODE_XCCONFIG_FILE',
      await prepare_xcode_compilation_cache(
        options.paths.root,
        folder.managed_ticket_folder,
        process.env.XCODE_XCCONFIG_FILE,
      ),
    );
  }
  identity.set(EXECUTOR_CHILD_ID_ENV, reference.child_id);
  identity.set(EXECUTOR_CAPABILITY_ENV, capability);
  identity.set(EXECUTOR_PROCESS_ENV, String(process.pid));
  identity.set(EXECUTOR_ROOT_ENV, options.paths.root);
  if (folder.ticket_artifacts !== null)
    identity.set('PLAN_TICKET_ARTIFACTS_DIR', folder.ticket_artifacts);
  identity.set(RECORD_ROOT_ENV, join(options.paths.run, 'worker-processes'));
  identity.set('PLAN_EXECUTOR_SOURCE_INCARNATION', reference.executor_incarnation);
  identity.set(NATIVE_SKILLS_DIR_ENV, join(generation, 'skills'));
  for (const { manifest } of BUILT_IN_MANIFESTS)
    for (const [name, value] of Object.entries(manifest.conversation_environment ?? {}))
      identity.set(name, value);
  for (const [name, value] of Object.entries(
    (await options.github?.environment_for(reference.child_id, capability)) ?? {},
  ))
    identity.set(name, value);
  return new ResolvedConversationStart({
    ...resolved,
    shared_skill_originals: (input.canonical_skill_snapshot.personal_version
      ? (options.skill_transfer?.shared ?? []).map((shared_folder) => ({
          personal: true,
          shared_folder,
        }))
      : input.canonical_skill_snapshot.sources
    ).flatMap(({ shared_folder, personal }) =>
      personal &&
      shared_folder &&
      !shared_folder.startsWith('.') &&
      !/[\\/\p{Cc}]/u.test(shared_folder)
        ? [join(options.workspace_home, '.agents', 'skills', shared_folder, 'SKILL.md')]
        : [],
    ),
    backend_key: parse_backend_instance_id(resolved.backend_key),
    workspace_folder: folder.workspace_folder,
    old_copies_off: options.old_copies?.off_for(
      resolved.backend_key,
      folder.workspace_folder,
      input.old_copies,
    ),
    workspace_path_policy: WorkspacePathPolicy.absolute,
    role_materials: new ConversationRoleMaterials({
      role_text,
      identity_environment_variables: [...identity],
    }),
  });
}
