import { bind_schedule_accounts } from '../../../schedules/accounts.ts';
import type { SchemaStepBody } from './contracts.ts';

export const reviewer_accounts_step: SchemaStepBody = {
  revision: 'ts_20270314_reviewer_accounts',
  apply(tx, data) {
    if (!data) throw new Error('Review upgrades need the previous account choices.');
    const defaults = new Map(
      data
        .all<{ backend_key: string; account_id: string }>(
          "SELECT backend_key,account_id FROM agent_accounts WHERE is_default=1 AND removed_at IS NULL AND owner_kind='person' AND owner_id='owner'",
        )
        .map((row) => [row.backend_key, row.account_id]),
    );
    const cloud = new Set(
      data
        .all<{ machine_id: string }>('SELECT machine_id FROM agent_sign_in_machines')
        .map((row) => row.machine_id),
    );
    cloud.add('cloud');
    const previous = (program: string, machine: string) =>
      cloud.has(machine) ? program : (defaults.get(program) ?? program);
    const running = new Map(
      data
        .all<{ id: string; account_id: string }>(
          "SELECT substr(agent_key,10) AS id,account_id FROM agents JOIN conversations USING(conversation_id) WHERE agent_key GLOB 'reviewer_*'",
        )
        .map((row) => [row.id, row.account_id]),
    );
    const recipients = new Map<string, string>();
    const notices = new Map<string, string>();
    type Agent = { kind: string; id: string };
    for (const row of data.all<{
      id: string;
      stage: string;
      machine_id: string;
      ceiling_holder: string;
    }>(
      "SELECT id,stage,machine_id,ceiling_holder FROM tickets WHERE pending_proposal IS NOT NULL AND json_valid(ceiling_holder) AND json_extract(ceiling_holder,'$.kind')='agent'",
    )) {
      const holder: Agent = JSON.parse(row.ceiling_holder);
      const old = holder.id;
      const prefix = row.id + '/' + row.stage + '/';
      const id = prefix + old;
      bind_schedule_accounts(
        { input: { ceiling_holder: holder } },
        (program) => running.get(id) ?? previous(program, row.machine_id),
      );
      if (old !== holder.id) {
        recipients.set(id, prefix + holder.id);
        notices.set(id, holder.id);
      }
    }
    data.text_function('review_accounts', (raw) => {
      const [machine_id, stage_reviewers, ceiling_holder, workflow, id, stage]: [
        string,
        Record<string, Agent | null>,
        Agent | null,
        unknown,
        string,
        string,
      ] = JSON.parse(raw);
      const pending = ceiling_holder && notices.get(id + '/' + stage + '/' + ceiling_holder.id);
      if (pending && ceiling_holder) {
        ceiling_holder.id = pending;
        stage_reviewers[stage] = ceiling_holder;
      }
      bind_schedule_accounts(
        { input: { machine_id, stage_reviewers, ceiling_holder, workflow } },
        previous,
      );
      return JSON.stringify([stage_reviewers, ceiling_holder, workflow]);
    });
    tx.run(`WITH changed AS MATERIALIZED (
      SELECT id,review_accounts(json_array(machine_id,json(stage_reviewers),json(ceiling_holder),json(workflow_json),id,stage)) AS value
      FROM tickets WHERE json_valid(stage_reviewers) AND json_valid(ceiling_holder) AND json_valid(workflow_json)
      AND (stage_reviewers LIKE '%"agent"%' OR workflow_json LIKE '%"reviewer"%')
    ) UPDATE tickets SET (stage_reviewers,ceiling_holder,workflow_json) =
      (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM changed WHERE changed.id=tickets.id)
      WHERE id IN (SELECT id FROM changed)`);
    tx.run(
      `UPDATE worker_types SET definition_json=json_extract(review_accounts(json_array('',json('{}'),NULL,json(definition_json),'','')),'$[2]') WHERE json_valid(definition_json) AND definition_json LIKE '%"reviewer"%'`,
    );
    if (!recipients.size) return;
    // The pending review owns the conversation and notice even if a previous assignment used the new key.
    data.text_function('review_recipient', (id) => recipients.get(id) ?? id);
    data.text_function(
      'review_key',
      (key) => 'reviewer_' + (recipients.get(key.slice(9)) ?? key.slice(9)),
    );
    data.text_function('review_notice', (raw) => {
      const [id, key]: [string, string] = JSON.parse(raw);
      const next = notices.get(id);
      const old = id.split('/').slice(2).join('/');
      return next && key.endsWith(':agent:' + old) ? key.slice(0, -old.length) + next : key;
    });
    for (const table of ['agents', 'agent_reset_ownership'])
      tx.run(
        `UPDATE OR REPLACE ${table} SET agent_key=review_key(agent_key) WHERE agent_key GLOB 'reviewer_*' AND agent_key<>review_key(agent_key)`,
      );
    tx.run(
      `UPDATE OR REPLACE needs SET need_key=review_notice(json_array(recipient_id,need_key)),recipient_id=review_recipient(recipient_id) WHERE recipient_kind='reviewer' AND recipient_id<>review_recipient(recipient_id)`,
    );
    for (const table of ['messages', 'recipient_lifecycles'])
      tx.run(
        `UPDATE OR REPLACE ${table} SET recipient_id=review_recipient(recipient_id) WHERE recipient_kind='reviewer' AND recipient_id<>review_recipient(recipient_id)`,
      );
    tx.run(
      "UPDATE machine_runs SET principal_id=review_recipient(principal_id) WHERE principal_kind='reviewer'",
    );
  },
};
