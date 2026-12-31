/**
 * The commands of GBrain that somebody looked at. The package proof checks these names before an upgrade.
 * `package_proof.ts` compares these lists with the real GBrain, and `ops/runbooks/gbrain-update.md`
 * says what to look for.
 */

/**
 * For the agents of the memory itself: those that the skills of their work name. They get no raw
 * data, because a pasted text of somebody else has no mark there. They bring no deleted page back,
 * because a person can have taken it away.
 */
export const MEMORY_AGENT_COMMANDS = [
  'whoami',
  'chronicle_day',
  'get_active_schema_pack',
  'schema_graph',
  'schema_explain_type',
  ...['search', 'query', 'search_exact', 'find_pages', 'list_pages', 'resolve_slugs', 'whois'],
  ...['get_page', 'get_tags', 'get_timeline', 'get_versions'],
  ...['get_links', 'get_backlinks', 'entity', 'entity_timeline', 'find_conflicts', 'recall'],
  ...['put_page', 'edit_page', 'append_page', 'put_raw_data', 'get_write_request'],
  ...['add_link', 'add_tag', 'add_timeline_entry', 'remember', 'takes_add', 'takes_update'],
  ...['delete_page', 'revert_version'],
];
/**
 * All that GBrain marks as only reading (`readOnlyHint`). Keys and passwords are removed from the
 * input of each other command, also of one that is new. A reader gets its input unchanged, because
 * a cursor can look like a key.
 */
export const READING_COMMANDS: readonly string[] = [
  ...['entity', 'synthesize', 'get_page', 'list_pages', 'fetch', 'find_pages', 'get_page_upload'],
  ...['get_write_request', 'list_write_requests', 'list_write_conflicts', 'search', 'query'],
  ...['assemble_evidence', 'search_modes', 'search_exact', 'search_by_image', 'get_tags'],
  ...['get_links', 'get_backlinks', 'list_link_sources', 'traverse_graph', 'wanted_pages'],
  ...['get_timeline', 'find_conflicts', 'entity_timeline', 'get_brain_health', 'get_versions'],
  ...['get_brain_identity', 'list_skills', 'get_skill', 'list_brain_skillpack', 'advisor'],
  ...['get_skill_asset', 'get_raw_data', 'resolve_slugs', 'get_chunks', 'whois', 'known_names'],
  ...['get_ingest_log', 'storage_find', 'storage_get', 'storage_list', 'check_claims'],
  ...['policy_check', 'agent_policy', 'policy_snapshot', 'capabilities', 'ledger', 'get_action'],
  ...['ledger_entries', 'find_orphans', 'rank_entities', 'get_calibration_profile', 'takes_list'],
  ...['takes_search', 'takes_scorecard', 'takes_calibration', 'whoami', 'sources_list'],
  ...['sources_status', 'sources_resolve_path', 'get_recent_salience', 'find_anomalies'],
  ...['chronicle_day', 'chronicle_on_this_day', 'chronicle_since', 'chronicle_last_seen'],
  ...['ontology_get', 'ontology_dimensions', 'ontology_conflicts', 'volunteer_chronicle'],
  ...['volunteer_context', 'extraction_pending', 'entity_identity_list', 'recall'],
  ...['context_pack', 'delta', 'memory_recall', 'get_memory_settings', 'find_contradictions'],
  ...['find_experts', 'find_trajectory', 'get_active_schema_pack', 'list_schema_packs'],
  ...['schema_stats', 'schema_lint', 'schema_graph', 'schema_explain_type'],
  ...['schema_review_orphans', 'library_list', 'library_cite', 'open_loops', 'household_due'],
  ...['at_risk', 'questions_list', 'questions_status', 'learned', 'onboarding_status'],
  ...['propose_jobs', 'task_context'],
];
/** Snapshot of the ordinary login with skill reading and advice enabled. */
export const AGENT_COMMANDS: readonly string[] = [
  ...new Set([
    ...MEMORY_AGENT_COMMANDS,
    ...READING_COMMANDS,
    ...['action_propose', 'confirm_memory', 'extract_entities', 'extract_facts', 'forget_fact'],
    ...['household_add', 'household_mark', 'learned_keep', 'learned_undo', 'log_action'],
    ...['log_ingest', 'loops_close', 'loops_mute', 'loops_unmute', 'memory_propose'],
    ...['memory_write', 'mute_notice', 'onboarding_off', 'ontology_propose', 'policy_reserve'],
    ...['promote_guest_note', 'propose_decide', 'questions_pin', 'questions_refresh'],
    ...['questions_unpin', 'rate_answer', 'correct', 'forget', 'memory_conversation_mode'],
    ...['restore_page', 'capture', 'put_pages', 'begin_page_upload', 'upload_page_part'],
    ...['commit_page_upload', 'abort_page_upload', 'cancel_write_request', 'remove_tag'],
    ...['remove_link', 'think', 'takes_resolve', 'takes_supersede', 'request_tools'],
  ]),
];
