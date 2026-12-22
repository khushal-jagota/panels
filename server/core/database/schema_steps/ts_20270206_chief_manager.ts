import type { SchemaStepBody } from './contracts.ts';

/** The owner of a chat, as its readers name it. The Boss keeps its own kind. */
const owner = (row: 'OLD' | 'NEW') =>
  `'owner_kind',CASE WHEN ${row}.agent_key='manager_chief' THEN 'chief' ELSE 'manager' END,'owner_id',substr(${row}.agent_key,9)`;
const supervises = (row: 'OLD' | 'NEW') => `substr(${row}.agent_key,1,8)='manager_'`;
const dirty = (row: 'OLD' | 'NEW') =>
  `INSERT INTO signal_publication_dirty SELECT ${row}.conversation_id WHERE ${row}.conversation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM signal_publication_dirty WHERE conversation_id=${row}.conversation_id);`;
const association = (row: 'OLD' | 'NEW', before: string, after: string, when: string) =>
  `INSERT INTO signal_publication_associations(value) SELECT json_object(${owner(row)},'relation','current','before_conversation_id',${before},'after_conversation_id',${after}) WHERE ${when};`;

/** The Boss is one fixed Manager. Its agent, its alerts and its Tickets name it as they name a Manager. */
export const chief_manager_step: SchemaStepBody = {
  revision: 'ts_20270206_chief_manager',
  apply(tx) {
    tx.run(
      `INSERT INTO managers(id,title,goal,project_id,manager_backend,manager_model,manager_reasoning_effort,
         created_at,updated_at,settled,recap,launch_configuration_is_explicit,page,page_revision,recap_updated_at,
         recap_requested_at,avatar_default_character,avatar_default_eyes,avatar_character,avatar_eyes,colour_default,colour)
       SELECT 'chief',c.label,'',NULL,c.employee_backend,c.employee_launch_model,c.employee_launch_reasoning_effort,
         0,COALESCE(c.recap_updated_at,0),0,c.recap,1,p.page,COALESCE(p.page_revision,0),c.recap_updated_at,
         c.recap_requested_at,'centurion','deadpan',c.avatar_character,c.avatar_eyes,'colour-steel',c.colour
       FROM chief_settings c LEFT JOIN chief_page p ON p.singleton=1 WHERE c.employee_id='chief_of_staff'`,
    );
    tx.run('DROP TABLE chief_settings');
    tx.run('DROP TABLE chief_page');
    tx.run(
      "DELETE FROM resource_source_versions WHERE source_kind IN ('chief-settings','chief-launch')",
    );
    // The database refuses this whatever the server asks.
    tx.run(
      "CREATE TRIGGER chief_manager_stays_active BEFORE UPDATE OF id,settled,archived_at ON managers WHEN OLD.id='chief' AND (NEW.id<>'chief' OR NEW.settled<>0 OR NEW.archived_at IS NOT NULL) BEGIN SELECT RAISE(ABORT,'The Boss can never be settled, archived or deleted'); END",
    );
    tx.run(
      "CREATE TRIGGER chief_manager_stays BEFORE DELETE ON managers WHEN OLD.id='chief' BEGIN SELECT RAISE(ABORT,'The Boss can never be settled, archived or deleted'); END",
    );

    for (const event of ['insert', 'update', 'delete'])
      tx.run(`DROP TRIGGER signal_source_agents_${event}`);
    for (const table of ['agents', 'agent_reset_ownership'])
      tx.run(`UPDATE ${table} SET agent_key='manager_chief' WHERE agent_key='chief_of_staff'`);
    tx.run(
      `CREATE TRIGGER signal_source_agents_insert AFTER INSERT ON agents BEGIN ${dirty('NEW')}${association('NEW', 'NULL', 'NEW.conversation_id', `${supervises('NEW')} AND NEW.conversation_id IS NOT NULL`)} END`,
    );
    tx.run(
      `CREATE TRIGGER signal_source_agents_update BEFORE UPDATE ON agents BEGIN ${dirty('OLD')}${dirty('NEW')}${association('NEW', 'OLD.conversation_id', 'NEW.conversation_id', `OLD.agent_key IS NEW.agent_key AND ${supervises('NEW')} AND OLD.conversation_id IS NOT NEW.conversation_id`)}${association('OLD', 'OLD.conversation_id', 'NULL', `OLD.agent_key IS NOT NEW.agent_key AND ${supervises('OLD')} AND OLD.conversation_id IS NOT NULL`)}${association('NEW', 'NULL', 'NEW.conversation_id', `OLD.agent_key IS NOT NEW.agent_key AND ${supervises('NEW')} AND NEW.conversation_id IS NOT NULL`)} END`,
    );
    tx.run(
      `CREATE TRIGGER signal_source_agents_delete BEFORE DELETE ON agents BEGIN ${dirty('OLD')}${association('OLD', 'OLD.conversation_id', 'NULL', `${supervises('OLD')} AND OLD.conversation_id IS NOT NULL`)} END`,
    );

    // The generations stay, so an alert that went out does not go out again.
    for (const table of [
      'notification_attention_edges',
      'notification_attention_state',
      'notification_deliveries',
      'notification_apns_deliveries',
    ]) {
      tx.run(
        `UPDATE ${table} SET subject_kind='manager',subject_id='chief' WHERE subject_kind='agent' AND subject_id='chief_of_staff'`,
      );
      tx.run(`DELETE FROM ${table} WHERE subject_kind='agent'`);
    }
    tx.run(
      "CREATE TABLE notification_preferences_next (subject_key TEXT NOT NULL CHECK (subject_key IN ('tickets','chief','managers','goals','panels')),notification_type TEXT NOT NULL CHECK (notification_type IN ('awaiting_reply','awaiting_answer','awaiting_approval','assigned','errored','stall_alarm','backup_failed')),enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),updated_at INTEGER NOT NULL, PRIMARY KEY(subject_key, notification_type))",
    );
    tx.run(
      "INSERT INTO notification_preferences_next SELECT CASE subject_key WHEN 'chief_of_staff' THEN 'chief' ELSE subject_key END,notification_type,enabled,updated_at FROM notification_preferences",
    );
    tx.run('DROP TABLE notification_preferences');
    tx.run('ALTER TABLE notification_preferences_next RENAME TO notification_preferences');

    tx.run("UPDATE tickets SET manager_id='chief' WHERE manager_kind='chief'");
    tx.run('DROP INDEX idx_tickets_list');
    tx.run('ALTER TABLE tickets DROP COLUMN manager_kind');
    tx.run(
      'CREATE INDEX idx_tickets_list ON tickets (manager_id,done_at,stage,is_backlogged,created_at,id,integrity_error_reason)',
    );
  },
};
