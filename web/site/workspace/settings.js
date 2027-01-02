import { claude_manifest } from "../../../server/drivers/claude/manifest";
import { codex_manifest } from "../../../server/drivers/codex/manifest";
import { antigravity_manifest } from "../../../server/drivers/antigravity/manifest";
import { queries } from "../../src/lib/queryCatalogue";
import { backends, boss, managers, workers as sampleWorkers, launchDefaults } from "./models";

import { NOTIFICATION_SUBJECTS, NOTIFICATION_TYPE_BY_ID } from "../../../server/notifications/contracts";
import types from "../../../server/worker_types/shipped_worker_types.json";
import { CODING_PACKAGE } from "../../../server/packages/coding/package";
import { selfImprovingStaffIsShown } from "../../src/lib/memory/shown";
const defaults = launchDefaults(sampleWorkers[0]);
const machine = {
  machine_id: "home",
  name: "Home",
  is_home: true,
  joined: true,
  icon: "server",
  available: true,
  running_workers: 6,
  waiting_tickets: 2,
};

export const coding = {
  ...CODING_PACKAGE,
  id: "coding",
  official: true,
  added_manager_id: null,
  author_manager_id: null,
};
export function sampleSettings(client, projects) {
  function seed(query, body) {
    client.setQueryData(query.queryKey, { body });
  }
  selfImprovingStaffIsShown.set(true);
  const skill = (name, markdown_body) => ({ name, markdown_body, description: "" });
  client.setQueryData(queries.chiefSettings().queryKey, (data) => ({
    body: {
      ...data.body,
      label: "The Boss",
      machine_id: "home",
      launch_defaults: launchDefaults(boss),
      skill: skill("panels-chief-of-staff", "Coordinate the Managers and bring decisions to the User."),
    },
  }));
  seed(queries.machines(), { machines: [machine], removed_with_work: [] });
  seed(queries.workMoves(), { move_everything_machine_id: null });
  seed(queries.serverMove(), { move: null });
  seed(queries.devices(), { home: machine, devices: [] });
  seed(queries.schedules(), []);
  seed(queries.watches(), { groups: [], reads: [] });
  seed(queries.archivedManagers(), { managers: [] });
  seed(queries.projects(), { projects });
  seed(queries.packages(), {
    packages: [{ ...coding, ticket_types: coding.ticket_types.map((item) => item.definition.label) }],
    list_enabled: false,
    list_error: null,
  });

  seed(queries.wrapped(true), { months: [], running: null, failed: null, missing: null });
  const workers = types.map(({ worker_type, label }) => ({ worker_type, label, launch_defaults: defaults }));
  seed(queries.workers(), { workers });
  seed(queries.supportedWorkerTypeManifests(), { worker_types: types });
  for (const record of types) {
    const type = record.worker_type;
    seed(queries.workerTypeLearning(type), { advice: "", stages: {} });
    seed(queries.worker(type), {
      manifest: record,
      settings: { worker_type: type, launch_defaults: defaults, specialist_skill: skill(type, record.label) },
    });
    seed(queries.workerTypeRecord(type), { ...record, guidance: "" });
  }
  seed(queries.skillsHome(), {
    skills: [
      skill("panels-manager", "Coordinate the work in this group."),
      skill("panels-worker", "Work through the stages and propose each result."),
    ],
  });
  seed(queries.startingFiles(), { starting_files: [] });
  seed(queries.managerLaunchDefaults(), launchDefaults(managers[0]));
  seed(queries.backends(), backends);
  const manifests = { claude: claude_manifest, codex: codex_manifest, antigravity: antigravity_manifest };
  seed(queries.agentAccess(), {
    programs: backends.map(({ backend_key: program, display_name, installed }) => {
      const { name, modes, starts_with: mode } = manifests[program].access;
      return {
        program,
        label: name ?? display_name,
        installed,
        modes,
        mode,
        detail: modes.find((item) => item.id === mode)?.detail,
        working: 0,
        takes_change: "now",
        missing_sandbox: [],
      };
    }),
  });
  seed(queries.agentAccounts(), { accounts: [] });
  seed(queries.dangerousMode(), { enabled: false });
  seed(queries.agentSignIns(), { sign_ins: [] });
  seed(queries.connections(), { accounts: [], cloud_accounts: [] });
  seed(queries.connectionDangerousMode(), { enabled: false });
  client.setQueryData(queries.bossInSlack().queryKey, { state: "not_connected" });
  client.setQueryData(queries.bossInTelegram().queryKey, { state: "not_connected" });
  client.setQueryData(queries.savedKeys().queryKey, []);
  const catalog = __SERVICE_CATALOG__;
  client.setQueryData(queries.connectionCatalog().queryKey, {
    ...catalog,
    byId: new Map(catalog.services.map((item) => [item.service, item])),
  });
  seed(queries.memoryTokens(), { tokens: null });
  seed(queries.memory(), { available: false, activity: "off", choices: null, agents: [] });
  seed(queries.notificationSettings(), {
    subjects: NOTIFICATION_SUBJECTS.map(({ key, label, notification_type_ids }) => ({
      key,
      label,
      types: notification_type_ids.map((id) => {
        const type = NOTIFICATION_TYPE_BY_ID.get(id);
        return { ...type, enabled: type.default_enabled };
      }),
    })),
  });
  seed(queries.usageAccounts(), { refresh: { running: false }, observed_at: null, accounts: [] });
}
