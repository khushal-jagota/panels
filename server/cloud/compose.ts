/** Joins the cloud computers to the other parts of one running home. */
import type { FastifyInstance } from 'fastify';
import { dirname, join } from 'node:path';
import type { ConnectionOperations } from '../connections/service.ts';
import { OWNER } from '../core/contracts.ts';
import type { Clock } from '../core/clock.ts';
import type { Config } from '../core/config.ts';
import { PromptDeliveryMode } from '../conversation/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { RECOVERY_PROMPT } from '../conversation/deploy_interruptions/coordinator.ts';
import type { WriteAdmission } from '../environments/write_admission.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { require_released_revision } from '../installation/join_command.ts';
import { accept_machine_link } from '../machine_link/home.ts';
import { replace_credential } from '../machines/executor_credentials.ts';
import { MachineRemovals } from '../machines/removal.ts';
import { supervisor_id, supervisor_with_id } from '../managers/supervisors.ts';
import { send_message } from '../message_delivery/service.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import { work_move_runtime } from '../work_moves/operations.ts';
import { needs_new_cloud_computer, replace_cloud_computer } from '../work_moves/removed_machine.ts';
import { bind_cloud_computers } from './bound.ts';
import type { CloudParts } from './contracts.ts';
import { CloudComputers } from './index.ts';
import { set_up_box } from './setup/index.ts';
import { MachinePackages } from './setup/package.ts';
import type { MachinePackageSource } from './setup/package.ts';

export interface CloudHome extends Pick<CloudParts, 'database' | 'changes'> {
  readonly config: Config;
  readonly clock: Clock;
  readonly system: ConversationSystem;
  readonly registry: HomeExecutorRegistry;
  readonly app: FastifyInstance;
  readonly write_admission: WriteAdmission;
  /** The sign-ins that the home keeps for its cloud computers. */
  readonly sign_ins: CloudParts['sign_ins'];
  /** Gives the login of the seller's account for each request. */
  readonly connections: ConnectionOperations;
}
export interface CloudAccounts extends Pick<CloudParts, 'seller' | 'sign_ins'> {
  /** Null when this home knows no releases. */
  machine_packages(): MachinePackageSource | null;
}
export function create_cloud_computers(home: CloudHome, accounts: CloudAccounts): CloudComputers {
  const { database, config, clock, system, registry, app } = home;
  const now = () => clock.nowUnix();
  let packages: MachinePackages | undefined;
  const machine_package = (signal: AbortSignal) => {
    const source = accounts.machine_packages();
    if (source === null) throw new Error('This home has no releases, so it has no machine code.');
    const root = join(dirname(config.db_path), 'cloud-machine-code');
    packages ??= new MachinePackages(root, require_released_revision(config.app_sha), source);
    return packages.get(signal);
  };
  const computers = new CloudComputers({
    database,
    changes: home.changes,
    seller: accounts.seller,
    sign_ins: accounts.sign_ins,
    writes_open: () => home.write_admission.writes_admitted,
    accept_link: (stream, machine_id) => accept_machine_link(app.server, stream, machine_id),
    presence: async (machine_id) => (await registry.ensure(machine_id)).presence,
    removals: new MachineRemovals({ database, system, registry, now }),
    start_moved: (operation) =>
      work_move_runtime(database).submit(
        { database, system, registry, now, principal: OWNER, left_removed_machine: true },
        operation,
      ),
    replace: (ticket_id) =>
      conversation_link_lock(`ticket:${ticket_id}`).run(async () => {
        if (database.read((sql) => needs_new_cloud_computer(sql, ticket_id)))
          await replace_cloud_computer(database, system, ticket_id, now());
      }),
    continue_work: async (owner, conversation_id, sender_message_id) => {
      await send_message(
        system,
        database,
        clock,
        { principal: OWNER, conversationId: null },
        owner.kind === 'ticket' ? owner : supervisor_with_id(supervisor_id(owner)),
        RECOVERY_PROMPT,
        PromptDeliveryMode.queue,
        { system_message: true, conversation_id, sender_message_id },
      );
    },
    prepare_set_up: async (signal) => {
      const machine = await machine_package(signal);
      return (box) =>
        set_up_box(box, machine, async () => {
          const { credential } = database.write((tx) => replace_credential(tx, box.machine_id));
          await registry.ensure(box.machine_id);
          return credential;
        });
    },
  });
  bind_cloud_computers(database, computers);
  return computers;
}
