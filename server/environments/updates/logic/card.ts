import type {
  MachineUpdateState,
  UpdateCardFacts,
  UpdateCardExperience,
  UpdateCardMachine,
  UpdateCardView,
} from '../view_contracts.d.ts';

export const update_copy = {
  confirm: {
    title: 'Update Regular Staff?',
    lead: 'Regular Staff restarts, then updates agent programs on each computer.',
    interruption: 'Active work stops, then resumes.',
    cancel: 'Cancel',
    action: 'Update',
  },
  updating: { title: 'Updating Regular Staff.', lead: 'It reopens by itself.' },
  late: { title: 'Updating Regular Staff.', lead: 'Taking longer than usual.' },
  done: { title: 'Updated.', lead: 'Opening Regular Staff.' },
  failed: {
    title: 'Not updated.',
    restored: 'Regular Staff is back as it was.',
    not_restored: "Regular Staff couldn't go back.",
    retry: 'Try again',
    continue: 'Continue',
    card: "Update didn't install",
    row: "Didn't install",
  },
  current: 'Regular Staff is up to date',
  phone: {
    update: 'Update Regular Staff',
    behind: 'Update this app in TestFlight first.',
    testflight: 'Open TestFlight',
  },
} satisfies UpdateCardExperience['copy'];

function experience(facts: UpdateCardFacts): UpdateCardExperience {
  const attempt = facts.attempt;
  const failed = facts.machines.filter(
    (machine) =>
      machine.state === 'failed' ||
      (machine.state === 'unavailable' && machine.attempt_id !== null),
  );
  const names = failed.map((machine) => machine.name);
  const last_name = names.at(-1);
  const phone_title =
    names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${last_name}` : last_name;
  return {
    copy: update_copy,
    failure:
      attempt?.state === 'failed'
        ? {
            detail: (facts.state === 'failed' ? facts.detail : null) ?? attempt.detail,
            previous_version_available:
              !!attempt.from_sha &&
              attempt.from_sha === facts.app_sha &&
              attempt.rollback_failed !== true &&
              facts.writes_admitted !== false,
          }
        : null,
    machine_failure: phone_title
      ? {
          title: `${names.length === 1 ? phone_title : `${names.length} machines`} didn't update`,
          phone_title: `${phone_title} didn't update`,
          phone_lead:
            names.length === 1
              ? 'It keeps running the version it had.'
              : 'They keep running the version they had.',
          can_retry: failed.some((machine) => machine.can_retry),
        }
      : null,
  };
}

export function update_card(facts: UpdateCardFacts): UpdateCardView {
  const allows = (action: UpdateCardFacts['allowed_actions'][number]) =>
    facts.allowed_actions.includes(action);
  const card = {
    detail: null,
    action: null,
    track: false,
    experience: experience(facts),
    impact: impact(facts),
    warnings: facts.state === 'available' ? device_warnings(facts) : [],
    machines: card_machines(facts).map((machine) => ({
      ...machine,
      label: machine_label(machine),
    })),
  };
  switch (facts.state) {
    case 'available':
      return {
        ...card,
        title: 'Update available',
        tone: 'settled',
        action:
          allows('update') && facts.available !== null
            ? { label: update_copy.confirm.action, does: 'install' }
            : null,
      };
    case 'updating':
      return { ...card, title: 'Updating…', tone: 'changing', track: true };
    case 'failed':
      return {
        ...card,
        title: update_copy.failed.card,
        tone: 'wrong',
        detail: facts.detail ?? facts.attempt?.detail ?? null,
        action:
          allows('retry') && facts.attempt !== null
            ? { label: update_copy.failed.retry, does: 'retry' }
            : null,
      };
    default:
      return { ...card, ...settled(facts) };
  }
}

function settled(facts: UpdateCardFacts): Pick<UpdateCardView, 'title' | 'tone' | 'detail'> {
  const installed =
    facts.attempt?.state === 'done' &&
    facts.app_sha !== '' &&
    facts.attempt.to_sha === facts.app_sha;
  const unchecked = facts.state === 'check_unavailable';
  const detail = unchecked ? 'Couldn’t confirm the latest version.' : null;
  const rows = facts.machines;
  if (rows.some((row) => row.state === 'failed' || row.state === 'unavailable'))
    return { title: 'Machine update needs attention', tone: 'wrong', detail };
  if (rows.some((row) => row.state === 'updating'))
    return { title: 'Updating machines…', tone: 'changing', detail };
  if (rows.some((row) => row.state === 'waiting'))
    return { title: 'Machine updates', tone: 'done', detail };
  if (unchecked)
    return { title: 'Couldn’t check for updates', tone: 'wrong', detail: facts.detail };
  if (facts.state === 'up_to_date') return { title: 'Up to date', tone: 'done', detail: null };
  if (installed) return { title: 'Update installed', tone: 'done', detail: null };
  return { title: 'Not checked for updates', tone: 'done', detail: null };
}

export function working_agents_message(count: number): string | null {
  if (!count) return null;
  return `You have ${count} ${count === 1 ? 'agent' : 'agents'} working.`;
}

function impact(facts: UpdateCardFacts): UpdateCardView['impact'] {
  const interruption =
    facts.state === 'available' || facts.allowed_actions.includes('retry')
      ? facts.interruption
      : facts.state === 'updating'
        ? facts.attempt?.interruption
        : null;
  const sentence = working_agents_message(interruption?.agents.length ?? 0);
  return sentence ? { sentence, agents: [] } : null;
}

function card_machines(facts: UpdateCardFacts): readonly MachineUpdateState[] {
  if (facts.state !== 'available' || facts.available === null) return facts.machines;
  return facts.machines.map((machine) =>
    machine.attempt_id !== null && machine.state !== 'current'
      ? machine
      : (facts.available_machines.find((offered) => offered.machine_id === machine.machine_id) ??
        machine),
  );
}

function machine_label(machine: MachineUpdateState): UpdateCardMachine['label'] {
  switch (machine.state) {
    case 'current':
      return machine.attempt_id ? 'Done' : 'Up to date';
    case 'available':
      return machine.present ? 'Will update' : 'Updates when it is back';
    case 'waiting':
      return 'Updates when it is back';
    case 'updating':
      return 'Updating…';
    case 'failed':
      return 'Update failed';
    case 'unavailable':
      return 'Needs an update to continue';
  }
}

function device_warnings(facts: UpdateCardFacts): string[] {
  const limits = facts.available?.compatibility;
  if (!limits) return [];
  const warnings = new Set<string>();
  for (const client of facts.client_versions) {
    if (
      client.kind === 'ios' &&
      client.build !== undefined &&
      client.build < limits.ios.minimum_build
    )
      warnings.add('Update the iPhone app in TestFlight first.');
    else if (
      client.kind === 'desktop' &&
      client.bridge_version !== undefined &&
      client.bridge_version < limits.desktop_shell.minimum_bridge_version
    )
      warnings.add('Your desktop app needs an update first.');
    else if (
      client.kind === 'machine' &&
      ((client.protocol_version !== undefined &&
        (client.protocol_version < limits.machine.minimum_protocol_version ||
          client.protocol_version > limits.machine.maximum_protocol_version)) ||
        (client.outbox_format !== undefined && client.outbox_format !== limits.outbox_format))
    ) {
      // The record of a name that a machine no longer uses stays, and no update can change it.
      const machine = facts.machines.find((row) => row.machine_id === client.device_id);
      if (machine) warnings.add(`${machine.name} needs an update to continue.`);
    }
  }
  return [...warnings];
}
