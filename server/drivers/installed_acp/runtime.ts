import { createHash } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { is_record } from '../../core/records.ts';
import { administrator_advisory } from '../../conversation/snapshot/advisory.ts';
import { parse_version } from '../../conversation/snapshot/logic/versions.ts';
import { VERSION_PROBE_TIMEOUT_SECONDS } from '../../conversation/snapshot/configuration.ts';
import type { BackendProbeEnvironment } from '../../conversation/snapshot/contracts.ts';
import { model } from '../../conversation/snapshot/catalogs/readers.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import type { ExecutorDriver } from '../core/executor.ts';

import { machine_configuration, local_command } from '../core/machine_configuration.ts';

// A remote start can carry role identity, never process or interpreter settings.
const identity_names = new Set([
  'PLAN_ACTOR',
  'PLAN_CONVERSATION_ID',
  'PLAN_TICKET_ID',
  'PLAN_MANAGER_ID',
  'PLAN_LAUNCH_TOKEN',
  'PLAN_TICKET_WORKSPACE_MANAGED',
  'PLAN_TICKET_PROJECT_ID',
  'PLAN_TICKET_ARTIFACTS_DIR',
  'REGULAR_STAFF_EXECUTOR_ROOT',
  'REGULAR_STAFF_EXECUTOR_CHILD_ID',
  'REGULAR_STAFF_EXECUTOR_CAPABILITY',
  'PLAN_EXECUTOR_SOURCE_INCARNATION',
  'REGULAR_STAFF_WORKER_PROCESS_ROOT',
  'REGULAR_STAFF_NATIVE_SKILLS_DIR',
  'XCODE_XCCONFIG_FILE',
]);

// Only the executor reads this file. No start, project or environment value supplies its path.
export function machine_agent(machine_id: string): ExecutorDriver | null {
  try {
    return configured_agent(machine_id, machine_configuration('installed-acp.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn(
        'Check the owner, permissions and contents of /etc/regular-staff/installed-acp.json.',
      );
    return null;
  }
}

export function configured_agent(machine_id: string, value: unknown): ExecutorDriver {
  if (!is_record(value)) throw new Error('Expected an installed agent configuration.');
  const { name, executable, args = [] } = value;
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    typeof executable !== 'string' ||
    !isAbsolute(executable) ||
    executable.includes('\0') ||
    !Array.isArray(args) ||
    !args.every((arg) => typeof arg === 'string' && !arg.includes('\0'))
  )
    throw new Error('Invalid installed agent configuration.');
  const argv = [executable, ...args];
  const local_update = local_command(value.update_command);
  const version_command =
    local_command(value.version_command) ?? (local_update && [executable, '--version']);
  async function read_version(environment: BackendProbeEnvironment) {
    if (!version_command) return null;
    const result = await environment.run(version_command, {
      timeout_seconds: VERSION_PROBE_TIMEOUT_SECONDS,
    });
    return result.exit_code === 0
      ? parse_version(result.standard_output + result.standard_error)
      : null;
  }
  // The picker requires a model id. Bind the default to this machine even for identical names.
  const id = createHash('sha256')
    .update(JSON.stringify([machine_id, name]))
    .digest('hex');
  const available = () => {
    try {
      accessSync(executable, constants.X_OK);
      return statSync(executable).isFile();
    } catch {
      return false;
    }
  };
  const missing = name + ' is unavailable. Check the installed agent on this machine.';
  return {
    child_factory(host) {
      return create_acp_child_factory(
        {
          label: name,
          use_agent_defaults: true,
          session_models: () => ({ current: id, fixed: true }),
          launch(start) {
            if (
              (start.model && start.model !== id) ||
              start.reasoning_effort !== null ||
              !available()
            )
              throw new Error(missing);
            if (
              start.role_materials?.identity_environment_variables.some(
                ([key]) => !identity_names.has(key),
              )
            )
              throw new Error('Unexpected environment override for the installed agent.');
            return {
              argv,
              inherited_environment: host.environment,
              environment_overrides: [['REGULAR_STAFF_SERVER_URL', host.panels_server_url]],
            };
          },
        },
        host,
      );
    },
    catalog() {
      return {
        status: {
          version_detects_upgrade: false,
          local_executable: executable,
          read_version: version_command ? read_version : undefined,
          async probe(context) {
            const installed = available();
            return {
              installed,
              executable_path: null,
              version: installed ? await read_version(context.environment) : null,
              identity: null,
              available_models: installed ? [model({ model_id: id, display_name: name })] : [],
              default_model_id: installed ? id : null,
              reasoning_effort_options: [],
              default_reasoning_effort: null,
              update_advisory:
                !installed || !context.discover_update_advisory
                  ? null
                  : local_update
                    ? administrator_advisory(local_update)
                    : {
                        install_method: 'manual_only',
                        update_command: null,
                        latest_version: null,
                        update_available: false,
                        detail:
                          'Ask the machine administrator to set update_command in /etc/regular-staff/installed-acp.json.',
                      },
              diagnoses: installed ? [] : [missing],
              models_complete: installed,
            };
          },
        },
      };
    },
  };
}
