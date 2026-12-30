/**
 * The commands of GBrain that somebody looked at. A new GBrain gives an agent nothing new by itself.
 * `package_proof.ts` compares these lists with the real GBrain, and `ops/runbooks/gbrain-update.md`
 * says what to look for.
 */

/**
 * For the agents of the memory itself: those that the skills of their work name. They get no raw
 * data, because a pasted text of somebody else has no mark there. They bring no deleted page back,
 * because a person can have taken it away.
 */
export const MEMORY_AGENT_COMMANDS = [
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
/** For every agent. */
export const AGENT_COMMANDS: readonly string[] = [
  ...MEMORY_AGENT_COMMANDS,
  ...[
    'correct',
    'forget',
    'memory_conversation_mode',
    'get_raw_data',
    'restore_page',
    'synthesize',
    'capture',
    'fetch',
    'put_pages',
    'begin_page_upload',
    'upload_page_part',
  ],
  ...['get_page_upload', 'commit_page_upload', 'abort_page_upload', 'list_write_requests'],
  ...['list_write_conflicts', 'cancel_write_request', 'assemble_evidence', 'search_modes'],
  ...['remove_tag', 'remove_link', 'list_link_sources', 'traverse_graph', 'wanted_pages'],
  ...['get_brain_health', 'get_brain_identity', 'list_skills', 'get_skill'],
  ...['list_brain_skillpack', 'get_skill_asset', 'get_chunks', 'known_names', 'get_ingest_log'],
  ...['storage_find', 'storage_get', 'storage_list', 'check_claims', 'policy_check'],
  ...['agent_policy', 'policy_snapshot', 'capabilities', 'ledger', 'get_action'],
  ...['ledger_entries', 'find_orphans', 'rank_entities', 'get_calibration_profile', 'takes_list'],
  ...['takes_search', 'think', 'takes_scorecard', 'takes_calibration', 'takes_resolve'],
  ...['takes_supersede', 'whoami', 'sources_list', 'sources_status', 'sources_resolve_path'],
  ...['request_tools', 'get_recent_salience', 'find_anomalies', 'chronicle_day'],
  ...['chronicle_on_this_day', 'chronicle_since', 'chronicle_last_seen', 'ontology_get'],
  ...['ontology_dimensions', 'ontology_conflicts', 'volunteer_chronicle', 'volunteer_context'],
  ...['extraction_pending', 'entity_identity_list', 'context_pack', 'delta', 'memory_recall'],
  ...['get_memory_settings', 'find_contradictions', 'find_experts', 'find_trajectory'],
  ...['list_schema_packs', 'schema_stats', 'schema_lint'],
  ...['schema_review_orphans', 'library_list'],
  ...['library_cite', 'open_loops', 'household_due', 'at_risk', 'questions_list'],
  ...['questions_status', 'learned', 'onboarding_status', 'propose_jobs', 'task_context'],
];
/** Known commands outside the operations exposed by this app. */
export const REFUSED_COMMANDS: readonly string[] = [
  'search_by_image',
  'action_propose',
  'confirm_memory',
  'extract_entities',
  'extract_facts',
  'forget_fact',
  'household_add',
  'household_mark',
  'learned_keep',
  'learned_undo',
  'log_action',
  'log_ingest',
  'loops_close',
  'loops_mute',
  'loops_unmute',
  'memory_propose',
  'memory_write',
  'mute_notice',
  'onboarding_off',
  'ontology_propose',
  'policy_reserve',
  'promote_guest_note',
  'propose_decide',
  'questions_pin',
  'questions_refresh',
  'questions_unpin',
  'rate_answer',
];
